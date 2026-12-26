import type React from "react";
import { useCallback, useEffect, useId, useMemo, useRef, useState } from "react";
import type { Contact, EntityId } from "../../domain";
import styles from "./InlineNewContactForm.module.css";
import type { PendingContactDraft } from "./types";

export interface InlineNewContactFormProps {
  readonly targetLabel: string;
  readonly existingContacts: readonly Contact[];
  readonly initialDraft?: PendingContactDraft | null;
  readonly nextTempId: () => string;
  readonly onSaveDraft: (draft: PendingContactDraft) => void;
  readonly onSelectExisting: (contactId: EntityId) => void;
  readonly onCancel: () => void;
  readonly onDirtyChange?: (dirty: boolean) => void;
}

export function InlineNewContactForm({
  targetLabel,
  existingContacts,
  initialDraft = null,
  nextTempId,
  onSaveDraft,
  onSelectExisting,
  onCancel,
  onDirtyChange,
}: InlineNewContactFormProps): React.JSX.Element {
  const initialName = initialDraft?.name ?? "";
  const initialRoleOrTrade = initialDraft?.role_or_trade ?? "";
  const initialPhone = initialDraft?.phone ?? "";
  const initialEmail = initialDraft?.email ?? "";
  const initialNotes = initialDraft?.notes ?? "";

  const [name, setName] = useState<string>(initialName);
  const [roleOrTrade, setRoleOrTrade] = useState<string>(initialRoleOrTrade);
  const [phone, setPhone] = useState<string>(initialPhone);
  const [email, setEmail] = useState<string>(initialEmail);
  const [notes, setNotes] = useState<string>(initialNotes);
  const [nameError, setNameError] = useState<string | null>(null);
  const [showDiscardConfirm, setShowDiscardConfirm] = useState<boolean>(false);

  const nameInputRef = useRef<HTMLInputElement | null>(null);
  const keepEditingButtonRef = useRef<HTMLButtonElement | null>(null);

  const formId = useId();
  const titleId = `${formId}-title`;
  const nameId = `${formId}-name`;
  const nameErrorId = `${formId}-name-error`;
  const roleId = `${formId}-role`;
  const phoneId = `${formId}-phone`;
  const emailId = `${formId}-email`;
  const notesId = `${formId}-notes`;
  const discardTitleId = `${formId}-discard-title`;

  const isEditing = initialDraft !== null;

  const isDirty =
    name !== initialName ||
    roleOrTrade !== initialRoleOrTrade ||
    phone !== initialPhone ||
    email !== initialEmail ||
    notes !== initialNotes;

  const isDirtyRef = useRef<boolean>(isDirty);
  isDirtyRef.current = isDirty;

  const showDiscardConfirmRef = useRef<boolean>(showDiscardConfirm);
  showDiscardConfirmRef.current = showDiscardConfirm;

  const onCancelRef = useRef(onCancel);
  onCancelRef.current = onCancel;

  const onDirtyChangeRef = useRef(onDirtyChange);
  onDirtyChangeRef.current = onDirtyChange;

  useEffect(() => {
    nameInputRef.current?.focus();
  }, []);

  useEffect(() => {
    onDirtyChangeRef.current?.(isDirty);
  }, [isDirty]);

  useEffect(() => {
    return () => {
      onDirtyChangeRef.current?.(false);
    };
  }, []);

  useEffect(() => {
    if (showDiscardConfirm) {
      keepEditingButtonRef.current?.focus();
    }
  }, [showDiscardConfirm]);

  const requestCancel = useCallback(() => {
    if (isDirtyRef.current) {
      setShowDiscardConfirm(true);
      return;
    }
    onCancelRef.current();
  }, []);

  // Capture-phase Escape handler strictly scoped to Layer 5 so Layer 4 stays open.
  useEffect(() => {
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key !== "Escape") {
        return;
      }
      event.preventDefault();
      event.stopPropagation();
      event.stopImmediatePropagation();

      if (showDiscardConfirmRef.current) {
        setShowDiscardConfirm(false);
        nameInputRef.current?.focus();
        return;
      }

      if (isDirtyRef.current) {
        setShowDiscardConfirm(true);
        return;
      }

      onCancelRef.current();
    };

    window.addEventListener("keydown", handleKeyDown, true);
    return () => {
      window.removeEventListener("keydown", handleKeyDown, true);
    };
  }, []);

  const duplicateContact = useMemo(() => {
    const normalized = name.trim().toLowerCase();
    if (normalized.length === 0) {
      return null;
    }
    return (
      existingContacts.find((contact) => contact.name.trim().toLowerCase() === normalized) ?? null
    );
  }, [existingContacts, name]);

  const handleSubmit = (event: React.FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const trimmedName = name.trim();
    if (trimmedName.length === 0) {
      setNameError("Contact name is required.");
      nameInputRef.current?.focus();
      return;
    }

    setNameError(null);
    const draft: PendingContactDraft = {
      tempId: initialDraft !== null ? initialDraft.tempId : nextTempId(),
      name: trimmedName,
      role_or_trade: roleOrTrade.trim(),
      phone: phone.trim(),
      email: email.trim(),
      notes: notes.trim(),
    };
    onSaveDraft(draft);
  };

  return (
    <section className={styles.container} aria-labelledby={titleId}>
      <div className={styles.header}>
        <h3 id={titleId} className={styles.title}>
          {isEditing ? "Edit Contact" : "New Contact"}
        </h3>
        <button
          type="button"
          className={styles.closeButton}
          aria-label="Close new contact form"
          onClick={requestCancel}
        >
          ×
        </button>
      </div>

      {showDiscardConfirm ? (
        <div className={styles.discardGuard} role="alertdialog" aria-labelledby={discardTitleId}>
          <p id={discardTitleId} className={styles.discardTitle}>
            Discard unsaved contact?
          </p>
          <div className={styles.discardActions}>
            <button
              ref={keepEditingButtonRef}
              type="button"
              className={styles.secondaryButton}
              onClick={() => {
                setShowDiscardConfirm(false);
                nameInputRef.current?.focus();
              }}
            >
              Keep Editing
            </button>
            <button
              type="button"
              className={styles.dangerButton}
              onClick={() => {
                setShowDiscardConfirm(false);
                onCancel();
              }}
            >
              Discard Contact
            </button>
          </div>
        </div>
      ) : null}

      <form className={styles.form} onSubmit={handleSubmit} noValidate>
        <div className={styles.field}>
          <label htmlFor={nameId} className={styles.label}>
            Name
            <span className={styles.requiredMark} aria-hidden="true">
              *
            </span>
          </label>
          <input
            ref={nameInputRef}
            id={nameId}
            type="text"
            className={styles.input}
            value={name}
            onChange={(event) => {
              setName(event.target.value);
              if (nameError !== null && event.target.value.trim().length > 0) {
                setNameError(null);
              }
            }}
            aria-required="true"
            aria-invalid={nameError !== null ? "true" : undefined}
            aria-describedby={nameError !== null ? nameErrorId : undefined}
            placeholder="e.g., Jordan Lee"
          />
          {nameError !== null ? (
            <p id={nameErrorId} role="alert" className={styles.errorAlert}>
              {nameError}
            </p>
          ) : null}
        </div>

        {duplicateContact !== null ? (
          <div className={styles.duplicateNudge} role="status">
            <span>&ldquo;{duplicateContact.name}&rdquo; is already in your Contacts</span>
            <button
              type="button"
              className={styles.duplicateAction}
              onClick={() => onSelectExisting(duplicateContact.id)}
            >
              Select existing
            </button>
          </div>
        ) : null}

        <div className={styles.field}>
          <label htmlFor={roleId} className={styles.label}>
            Role / Trade
          </label>
          <input
            id={roleId}
            type="text"
            className={styles.input}
            value={roleOrTrade}
            onChange={(event) => setRoleOrTrade(event.target.value)}
            placeholder="e.g., Electrician, Plumber"
          />
        </div>

        <div className={styles.field}>
          <label htmlFor={phoneId} className={styles.label}>
            Phone
          </label>
          <input
            id={phoneId}
            type="tel"
            className={styles.input}
            value={phone}
            onChange={(event) => setPhone(event.target.value)}
            placeholder="Optional"
          />
        </div>

        <div className={styles.field}>
          <label htmlFor={emailId} className={styles.label}>
            Email
          </label>
          <input
            id={emailId}
            type="email"
            className={styles.input}
            value={email}
            onChange={(event) => setEmail(event.target.value)}
            placeholder="Optional"
          />
        </div>

        <div className={styles.field}>
          <label htmlFor={notesId} className={styles.label}>
            Notes
          </label>
          <textarea
            id={notesId}
            rows={2}
            className={styles.textarea}
            value={notes}
            onChange={(event) => setNotes(event.target.value)}
            placeholder="Optional quote details or access notes"
          />
        </div>

        <div className={styles.footer}>
          <button type="button" className={styles.secondaryButton} onClick={requestCancel}>
            Cancel
          </button>
          <button type="submit" className={styles.primaryButton}>
            {isEditing ? "Save Contact" : `Add to ${targetLabel}`}
          </button>
        </div>
      </form>
    </section>
  );
}

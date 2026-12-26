import { X } from "lucide-react";
import type React from "react";
import { useEffect, useId, useMemo, useRef, useState } from "react";
import {
  type BundleKind,
  type CasaOpsGraph,
  type EntityId,
  getEntityTitle,
  type Space,
} from "../../domain";
import { BUNDLE_CONTACT_ROLE_LABELS, BUNDLE_KIND_LABELS } from "../format/labels";
import { type CreateEntityModalState, useCasaOpsApp } from "../state/context";
import styles from "./EntityCreateModals.module.css";

const FOCUSABLE_SELECTOR =
  'button:not([disabled]), [href], input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])';

const BUNDLE_KINDS: readonly BundleKind[] = ["vendor_quote", "work_window", "purchase_batch"];

interface IndentedSpaceOption {
  readonly id: EntityId;
  readonly label: string;
}

function buildIndentedSpaceOptions(graph: CasaOpsGraph): readonly IndentedSpaceOption[] {
  const childrenByParent = new Map<EntityId | null, Space[]>();
  for (const space of Object.values(graph.spaces)) {
    const parentKey =
      space.parent_id !== null && graph.spaces[space.parent_id] !== undefined
        ? space.parent_id
        : null;
    const list = childrenByParent.get(parentKey);
    if (list !== undefined) {
      list.push(space);
    } else {
      childrenByParent.set(parentKey, [space]);
    }
  }

  for (const list of childrenByParent.values()) {
    list.sort((a, b) => a.title.localeCompare(b.title));
  }

  const options: IndentedSpaceOption[] = [];
  const visited = new Set<EntityId>();

  const walk = (parentId: EntityId | null, depth: number) => {
    const children = childrenByParent.get(parentId) ?? [];
    for (const space of children) {
      if (visited.has(space.id)) {
        continue;
      }
      visited.add(space.id);
      const prefix = depth === 0 ? "" : `${"\u00A0\u00A0".repeat(depth)}↳ `;
      options.push({
        id: space.id,
        label: `${prefix}${space.title}`,
      });
      walk(space.id, depth + 1);
    }
  };

  walk(null, 0);
  return options;
}

export function EntityCreateModals(): React.JSX.Element | null {
  const {
    createModal,
    closeCreateModal,
    graph,
    pendingDialog,
    inspectEntity,
    createSpaceEntity,
    createBundleEntity,
    createContactEntity,
  } = useCasaOpsApp();

  // Space fields
  const [spaceTitle, setSpaceTitle] = useState("");
  const [parentSpaceId, setParentSpaceId] = useState("");
  const [spaceDescription, setSpaceDescription] = useState("");

  // Bundle fields
  const [bundleTitle, setBundleTitle] = useState("");
  const [bundleKind, setBundleKind] = useState<BundleKind>("vendor_quote");
  const [bundleDescription, setBundleDescription] = useState("");
  const [bundleNotes, setBundleNotes] = useState("");

  // Contact fields
  const [contactName, setContactName] = useState("");
  const [contactTrade, setContactTrade] = useState("");
  const [contactPhone, setContactPhone] = useState("");
  const [contactEmail, setContactEmail] = useState("");
  const [contactNotes, setContactNotes] = useState("");

  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [isSubmitting, setIsSubmitting] = useState(false);

  const modalRef = useRef<HTMLDivElement | null>(null);
  const firstInputRef = useRef<HTMLInputElement | null>(null);
  const previousFocusRef = useRef<HTMLElement | null>(null);
  const lastModalRef = useRef<CreateEntityModalState | null>(null);

  const headingId = useId();
  const primaryInputId = useId();
  const secondFieldId = useId();
  const thirdFieldId = useId();
  const fourthFieldId = useId();
  const fifthFieldId = useId();

  const spaceOptions = useMemo(() => buildIndentedSpaceOptions(graph), [graph]);

  // Initialize form state ONLY when createModal opens or changes reference
  useEffect(() => {
    if (createModal === null) {
      lastModalRef.current = null;
      return;
    }
    if (lastModalRef.current === createModal) {
      return;
    }
    lastModalRef.current = createModal;

    setSpaceTitle("");
    setParentSpaceId(createModal.kind === "space" ? (createModal.parentSpaceId ?? "") : "");
    setSpaceDescription("");

    setBundleTitle("");
    setBundleKind("vendor_quote");
    setBundleDescription("");
    setBundleNotes("");

    setContactName("");
    setContactTrade("");
    setContactPhone("");
    setContactEmail("");
    setContactNotes("");

    setErrorMessage(null);
    setIsSubmitting(false);
  }, [createModal]);

  const isOpen = createModal !== null;

  // Focus capture/restore on open/close
  useEffect(() => {
    if (!isOpen) {
      return;
    }
    previousFocusRef.current =
      document.activeElement instanceof HTMLElement ? document.activeElement : null;
    firstInputRef.current?.focus();

    return () => {
      const target = previousFocusRef.current;
      previousFocusRef.current = null;
      if (target?.isConnected) {
        target.focus();
      }
    };
  }, [isOpen]);

  // Escape closes unless a higher-layer pendingDialog is open
  useEffect(() => {
    if (!isOpen) {
      return;
    }
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key !== "Escape") {
        return;
      }
      if (pendingDialog !== null) {
        return;
      }
      event.preventDefault();
      closeCreateModal();
    };
    window.addEventListener("keydown", handleKeyDown);
    return () => {
      window.removeEventListener("keydown", handleKeyDown);
    };
  }, [isOpen, pendingDialog, closeCreateModal]);

  if (createModal === null) {
    return null;
  }

  const handleTrapTab = (event: React.KeyboardEvent<HTMLDivElement>) => {
    if (event.key !== "Tab") {
      return;
    }
    const modalEl = modalRef.current;
    if (modalEl === null) {
      return;
    }
    const focusables = Array.from(modalEl.querySelectorAll<HTMLElement>(FOCUSABLE_SELECTOR));
    const first = focusables[0];
    const last = focusables[focusables.length - 1];
    if (first === undefined || last === undefined) {
      return;
    }
    if (event.shiftKey) {
      if (document.activeElement === first || !modalEl.contains(document.activeElement)) {
        event.preventDefault();
        last.focus();
      }
    } else if (document.activeElement === last || !modalEl.contains(document.activeElement)) {
      event.preventDefault();
      first.focus();
    }
  };

  const handleSpaceSubmit = async (event: React.FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const trimmed = spaceTitle.trim();
    if (trimmed === "") {
      setErrorMessage("Please enter a title before saving.");
      firstInputRef.current?.focus();
      return;
    }
    setErrorMessage(null);
    setIsSubmitting(true);
    try {
      const trimmedDesc = spaceDescription.trim();
      const result = await createSpaceEntity({
        title: trimmed,
        ...(trimmedDesc !== "" ? { description: trimmedDesc } : {}),
        parentId: parentSpaceId === "" ? null : parentSpaceId,
      });
      if (result.ok) {
        closeCreateModal();
        inspectEntity(result.entityId);
      } else {
        setErrorMessage(result.message);
      }
    } finally {
      setIsSubmitting(false);
    }
  };

  const handleBundleSubmit = async (event: React.FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const trimmed = bundleTitle.trim();
    if (trimmed === "") {
      setErrorMessage("Please enter a title before saving.");
      firstInputRef.current?.focus();
      return;
    }
    setErrorMessage(null);
    setIsSubmitting(true);
    try {
      const trimmedDesc = bundleDescription.trim();
      const trimmedNotes = bundleNotes.trim();
      const result = await createBundleEntity({
        title: trimmed,
        kind: bundleKind,
        ...(trimmedDesc !== "" ? { description: trimmedDesc } : {}),
        ...(trimmedNotes !== "" ? { notes: trimmedNotes } : {}),
      });
      if (result.ok) {
        closeCreateModal();
        inspectEntity(result.entityId);
      } else {
        setErrorMessage(result.message);
      }
    } finally {
      setIsSubmitting(false);
    }
  };

  const handleContactSubmit = async (event: React.FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const trimmedName = contactName.trim();
    if (trimmedName === "") {
      setErrorMessage("Please enter a name before saving.");
      firstInputRef.current?.focus();
      return;
    }
    setErrorMessage(null);
    setIsSubmitting(true);
    try {
      const trimmedTrade = contactTrade.trim();
      const trimmedPhone = contactPhone.trim();
      const trimmedEmail = contactEmail.trim();
      const trimmedNotes = contactNotes.trim();
      const result = await createContactEntity({
        name: trimmedName,
        ...(trimmedTrade !== "" ? { roleOrTrade: trimmedTrade } : {}),
        ...(trimmedPhone !== "" ? { phone: trimmedPhone } : {}),
        ...(trimmedEmail !== "" ? { email: trimmedEmail } : {}),
        ...(trimmedNotes !== "" ? { notes: trimmedNotes } : {}),
        ...(createModal.kind === "contact" && createModal.autoLinkEntityId !== undefined
          ? {
              autoLink: {
                entityId: createModal.autoLinkEntityId,
                ...(createModal.autoLinkRole !== undefined
                  ? { role: createModal.autoLinkRole }
                  : {}),
              },
            }
          : {}),
      });
      if (result.ok) {
        closeCreateModal();
      } else {
        setErrorMessage(result.message);
      }
    } finally {
      setIsSubmitting(false);
    }
  };

  const heading =
    createModal.kind === "space"
      ? "New Space"
      : createModal.kind === "bundle"
        ? "New Bundle"
        : "New Contact";

  const autoLinkTargetTitle =
    createModal.kind === "contact" && createModal.autoLinkEntityId !== undefined
      ? (getEntityTitle(graph, createModal.autoLinkEntityId) ?? createModal.autoLinkEntityId)
      : null;

  return (
    <div className={styles.backdrop}>
      <button
        type="button"
        tabIndex={-1}
        aria-label="Dismiss create dialog"
        className={styles.backdropButton}
        onClick={closeCreateModal}
      />
      <div
        ref={modalRef}
        role="dialog"
        aria-modal="true"
        aria-labelledby={headingId}
        tabIndex={-1}
        className={styles.modal}
        onKeyDown={handleTrapTab}
      >
        <div className={styles.header}>
          <h2 id={headingId} className={styles.title}>
            {heading}
          </h2>
          <button
            type="button"
            className={styles.closeButton}
            aria-label="Close modal"
            onClick={closeCreateModal}
          >
            <X size={18} aria-hidden="true" />
          </button>
        </div>

        {createModal.kind === "space" && (
          <form
            className={styles.form}
            onSubmit={(event) => {
              void handleSpaceSubmit(event);
            }}
          >
            <div className={styles.field}>
              <label htmlFor={primaryInputId} className={styles.label}>
                Title
              </label>
              <input
                ref={firstInputRef}
                id={primaryInputId}
                type="text"
                className={styles.input}
                placeholder="e.g., Primary Bath, Kitchen, Back Yard"
                value={spaceTitle}
                onChange={(event) => setSpaceTitle(event.target.value)}
              />
            </div>

            <div className={styles.field}>
              <label htmlFor={secondFieldId} className={styles.label}>
                Parent Space
              </label>
              <select
                id={secondFieldId}
                className={styles.select}
                value={parentSpaceId}
                onChange={(event) => setParentSpaceId(event.target.value)}
              >
                <option value="">None (Top-level / Whole House)</option>
                {spaceOptions.map((option) => (
                  <option key={option.id} value={option.id}>
                    {option.label}
                  </option>
                ))}
              </select>
            </div>

            <div className={styles.field}>
              <label htmlFor={thirdFieldId} className={styles.label}>
                Description (optional)
              </label>
              <textarea
                id={thirdFieldId}
                className={styles.textarea}
                placeholder="Short note about this room or zone"
                value={spaceDescription}
                onChange={(event) => setSpaceDescription(event.target.value)}
              />
            </div>

            {errorMessage !== null && (
              <p role="alert" className={styles.errorAlert}>
                {errorMessage}
              </p>
            )}

            <div className={styles.actions}>
              <button
                type="button"
                className={styles.secondaryButton}
                disabled={isSubmitting}
                onClick={closeCreateModal}
              >
                Cancel
              </button>
              <button type="submit" className={styles.primaryButton} disabled={isSubmitting}>
                Create Space
              </button>
            </div>
          </form>
        )}

        {createModal.kind === "bundle" && (
          <form
            className={styles.form}
            onSubmit={(event) => {
              void handleBundleSubmit(event);
            }}
          >
            <div className={styles.field}>
              <label htmlFor={primaryInputId} className={styles.label}>
                Title
              </label>
              <input
                ref={firstInputRef}
                id={primaryInputId}
                type="text"
                className={styles.input}
                placeholder="e.g., Electrical Quotes, Spring Hardware Order"
                value={bundleTitle}
                onChange={(event) => setBundleTitle(event.target.value)}
              />
            </div>

            <div className={styles.field}>
              <label htmlFor={secondFieldId} className={styles.label}>
                Bundle Type
              </label>
              <select
                id={secondFieldId}
                className={styles.select}
                value={bundleKind}
                onChange={(event) => setBundleKind(event.target.value as BundleKind)}
              >
                {BUNDLE_KINDS.map((kind) => (
                  <option key={kind} value={kind}>
                    {BUNDLE_KIND_LABELS[kind]}
                  </option>
                ))}
              </select>
            </div>

            <div className={styles.field}>
              <label htmlFor={thirdFieldId} className={styles.label}>
                Description (optional)
              </label>
              <textarea
                id={thirdFieldId}
                className={styles.textarea}
                placeholder="What this bundle groups together"
                value={bundleDescription}
                onChange={(event) => setBundleDescription(event.target.value)}
              />
            </div>

            <div className={styles.field}>
              <label htmlFor={fourthFieldId} className={styles.label}>
                Notes (optional)
              </label>
              <textarea
                id={fourthFieldId}
                className={styles.textarea}
                placeholder="Quote notes, scheduling constraints, or batch details"
                value={bundleNotes}
                onChange={(event) => setBundleNotes(event.target.value)}
              />
            </div>

            {errorMessage !== null && (
              <p role="alert" className={styles.errorAlert}>
                {errorMessage}
              </p>
            )}

            <div className={styles.actions}>
              <button
                type="button"
                className={styles.secondaryButton}
                disabled={isSubmitting}
                onClick={closeCreateModal}
              >
                Cancel
              </button>
              <button type="submit" className={styles.primaryButton} disabled={isSubmitting}>
                Create Bundle
              </button>
            </div>
          </form>
        )}

        {createModal.kind === "contact" && (
          <form
            className={styles.form}
            onSubmit={(event) => {
              void handleContactSubmit(event);
            }}
          >
            {autoLinkTargetTitle !== null && (
              <p className={styles.contextBanner}>
                Will link to <strong>{autoLinkTargetTitle}</strong>
                {createModal.autoLinkRole !== undefined && createModal.autoLinkRole !== null
                  ? ` as ${BUNDLE_CONTACT_ROLE_LABELS[createModal.autoLinkRole]}`
                  : ""}
                .
              </p>
            )}

            <div className={styles.field}>
              <label htmlFor={primaryInputId} className={styles.label}>
                Name
              </label>
              <input
                ref={firstInputRef}
                id={primaryInputId}
                type="text"
                className={styles.input}
                placeholder="e.g., Rivera Electric"
                value={contactName}
                onChange={(event) => setContactName(event.target.value)}
              />
            </div>

            <div className={styles.field}>
              <label htmlFor={secondFieldId} className={styles.label}>
                Role / Trade
              </label>
              <input
                id={secondFieldId}
                type="text"
                className={styles.input}
                placeholder="e.g., Electrician, Plumber, HOA Manager"
                value={contactTrade}
                onChange={(event) => setContactTrade(event.target.value)}
              />
            </div>

            <div className={styles.field}>
              <label htmlFor={thirdFieldId} className={styles.label}>
                Phone
              </label>
              <input
                id={thirdFieldId}
                type="tel"
                className={styles.input}
                placeholder="e.g., +1-555-0100"
                value={contactPhone}
                onChange={(event) => setContactPhone(event.target.value)}
              />
            </div>

            <div className={styles.field}>
              <label htmlFor={fourthFieldId} className={styles.label}>
                Email
              </label>
              <input
                id={fourthFieldId}
                type="email"
                className={styles.input}
                placeholder="e.g., quotes@vendor.example"
                value={contactEmail}
                onChange={(event) => setContactEmail(event.target.value)}
              />
            </div>

            <div className={styles.field}>
              <label htmlFor={fifthFieldId} className={styles.label}>
                Notes
              </label>
              <textarea
                id={fifthFieldId}
                className={styles.textarea}
                placeholder="Availability, referrals, or quote preferences"
                value={contactNotes}
                onChange={(event) => setContactNotes(event.target.value)}
              />
            </div>

            {errorMessage !== null && (
              <p role="alert" className={styles.errorAlert}>
                {errorMessage}
              </p>
            )}

            <div className={styles.actions}>
              <button
                type="button"
                className={styles.secondaryButton}
                disabled={isSubmitting}
                onClick={closeCreateModal}
              >
                Cancel
              </button>
              <button type="submit" className={styles.primaryButton} disabled={isSubmitting}>
                Create Contact
              </button>
            </div>
          </form>
        )}
      </div>
    </div>
  );
}

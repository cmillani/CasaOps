import {
  Check,
  Copy,
  ExternalLink,
  FileText,
  Link2,
  MoreHorizontal,
  Pencil,
  Pin,
  Plus,
  Trash2,
} from "lucide-react";
import type React from "react";
import { useEffect, useId, useMemo, useRef, useState } from "react";
import {
  type EntityId,
  getOwnRecordValue,
  type IsoTimestamp,
  type ReferenceSpec,
  validateHttpUrl,
} from "../../domain";
import { useCasaOpsApp } from "../state/context";
import styles from "./ReferenceSpecsCard.module.css";

export interface ReferenceSpecsCardProps {
  readonly spaceId: EntityId;
  readonly onDirtyChange?: (isDirty: boolean) => void;
}

interface EditBaseline {
  readonly kind: "note" | "link";
  readonly label: string;
  readonly value: string;
  readonly updatedAt: IsoTimestamp;
}

type FormMode =
  | { readonly kind: "closed" }
  | { readonly kind: "add" }
  | { readonly kind: "edit"; readonly specId: EntityId; readonly baseline: EditBaseline };

const HTTP_SCHEME_PREFIX = /^https?:\/\//i;
const FEEDBACK_RESET_MS = 2000;

function orderSpecsByCreatedAt(
  specs: readonly ReferenceSpec[],
  spaceId: EntityId,
): readonly ReferenceSpec[] {
  const indexed: { readonly spec: ReferenceSpec; readonly index: number }[] = [];
  for (let i = 0; i < specs.length; i += 1) {
    const spec = specs[i];
    if (spec !== undefined && spec.entity_id === spaceId) {
      indexed.push({ spec, index: i });
    }
  }
  indexed.sort((a, b) => {
    const diff = Date.parse(a.spec.created_at) - Date.parse(b.spec.created_at);
    if (!Number.isNaN(diff) && diff !== 0) {
      return diff;
    }
    return a.index - b.index;
  });
  return indexed.map((entry) => entry.spec);
}

function formatCopyAllNotes(spaceTitle: string, noteSpecs: readonly ReferenceSpec[]): string {
  const lines = noteSpecs.map((spec) => `- ${spec.label}: ${spec.value}`);
  return `${spaceTitle}\n${lines.join("\n")}`;
}

export function ReferenceSpecsCard({
  spaceId,
  onDirtyChange,
}: ReferenceSpecsCardProps): React.JSX.Element | null {
  const { graph, copyText, addSpaceSpec, updateSpaceSpec, removeSpaceSpec } = useCasaOpsApp();
  const space = getOwnRecordValue(graph.spaces, spaceId);

  const labelInputId = useId();
  const valueInputId = useId();

  const [formMode, setFormMode] = useState<FormMode>({ kind: "closed" });
  const [draftKind, setDraftKind] = useState<"note" | "link">("note");
  const [draftLabel, setDraftLabel] = useState("");
  const [draftValue, setDraftValue] = useState("");
  const [formError, setFormError] = useState<string | null>(null);
  const [isSubmitting, setIsSubmitting] = useState(false);

  const [openMenuSpecId, setOpenMenuSpecId] = useState<EntityId | null>(null);
  const [confirmDeleteSpecId, setConfirmDeleteSpecId] = useState<EntityId | null>(null);
  const [copiedAll, setCopiedAll] = useState(false);
  const [copiedSpecId, setCopiedSpecId] = useState<EntityId | null>(null);

  const copiedAllTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const copiedSpecTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const previousSpaceIdRef = useRef<EntityId>(spaceId);

  const specs = useMemo(
    () => orderSpecsByCreatedAt(graph.reference_specs, spaceId),
    [graph.reference_specs, spaceId],
  );
  const noteSpecs = useMemo(() => specs.filter((spec) => spec.kind === "note"), [specs]);

  // Reset local editor/menu state when switching to a different Space
  useEffect(() => {
    if (previousSpaceIdRef.current !== spaceId) {
      previousSpaceIdRef.current = spaceId;
      setFormMode({ kind: "closed" });
      setDraftKind("note");
      setDraftLabel("");
      setDraftValue("");
      setFormError(null);
      setOpenMenuSpecId(null);
      setConfirmDeleteSpecId(null);
    }
  }, [spaceId]);

  useEffect(() => {
    return () => {
      if (copiedAllTimerRef.current !== null) {
        clearTimeout(copiedAllTimerRef.current);
      }
      if (copiedSpecTimerRef.current !== null) {
        clearTimeout(copiedSpecTimerRef.current);
      }
    };
  }, []);

  const currentRemoteSpec = useMemo(() => {
    if (formMode.kind !== "edit") {
      return undefined;
    }
    return specs.find((spec) => spec.id === formMode.specId);
  }, [formMode, specs]);

  const isDirty = useMemo(() => {
    if (formMode.kind === "closed") {
      return false;
    }
    if (formMode.kind === "add") {
      return draftLabel.trim().length > 0 || draftValue.trim().length > 0;
    }
    return (
      draftKind !== formMode.baseline.kind ||
      draftLabel !== formMode.baseline.label ||
      draftValue !== formMode.baseline.value
    );
  }, [formMode, draftKind, draftLabel, draftValue]);

  const remoteChanged = useMemo(() => {
    if (formMode.kind !== "edit" || currentRemoteSpec === undefined) {
      return false;
    }
    const { baseline } = formMode;
    return (
      currentRemoteSpec.updated_at !== baseline.updatedAt ||
      currentRemoteSpec.kind !== baseline.kind ||
      currentRemoteSpec.label !== baseline.label ||
      currentRemoteSpec.value !== baseline.value
    );
  }, [formMode, currentRemoteSpec]);

  const remoteDeleted = formMode.kind === "edit" && currentRemoteSpec === undefined;
  const hasRemoteConflict = formMode.kind === "edit" && remoteChanged && isDirty;

  // Auto-sync remote updates when edit draft has not been modified yet
  useEffect(() => {
    if (formMode.kind === "edit" && currentRemoteSpec !== undefined && remoteChanged && !isDirty) {
      setDraftKind(currentRemoteSpec.kind);
      setDraftLabel(currentRemoteSpec.label);
      setDraftValue(currentRemoteSpec.value);
      setFormMode({
        kind: "edit",
        specId: currentRemoteSpec.id,
        baseline: {
          kind: currentRemoteSpec.kind,
          label: currentRemoteSpec.label,
          value: currentRemoteSpec.value,
          updatedAt: currentRemoteSpec.updated_at,
        },
      });
    }
  }, [formMode, currentRemoteSpec, remoteChanged, isDirty]);

  useEffect(() => {
    onDirtyChange?.(isDirty);
  }, [isDirty, onDirtyChange]);

  useEffect(() => {
    return () => {
      onDirtyChange?.(false);
    };
  }, [onDirtyChange]);

  // Close row overflow menu on Escape
  useEffect(() => {
    if (openMenuSpecId === null) {
      return undefined;
    }
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        setOpenMenuSpecId(null);
      }
    };
    window.addEventListener("keydown", handleKeyDown);
    return () => {
      window.removeEventListener("keydown", handleKeyDown);
    };
  }, [openMenuSpecId]);

  if (space === undefined) {
    return null;
  }

  const trimmedDraftValue = draftValue.trim();
  const canSuggestHttps =
    draftKind === "link" &&
    trimmedDraftValue.length > 0 &&
    !HTTP_SCHEME_PREFIX.test(trimmedDraftValue) &&
    validateHttpUrl(`https://${trimmedDraftValue}`).ok;

  const triggerCopyAllFeedback = () => {
    setCopiedAll(true);
    if (copiedAllTimerRef.current !== null) {
      clearTimeout(copiedAllTimerRef.current);
    }
    copiedAllTimerRef.current = setTimeout(() => {
      setCopiedAll(false);
      copiedAllTimerRef.current = null;
    }, FEEDBACK_RESET_MS);
  };

  const triggerRowCopyFeedback = (specId: EntityId) => {
    setCopiedSpecId(specId);
    if (copiedSpecTimerRef.current !== null) {
      clearTimeout(copiedSpecTimerRef.current);
    }
    copiedSpecTimerRef.current = setTimeout(() => {
      setCopiedSpecId((prev) => (prev === specId ? null : prev));
      copiedSpecTimerRef.current = null;
    }, FEEDBACK_RESET_MS);
  };

  const handleCopyAll = async () => {
    if (noteSpecs.length === 0) {
      return;
    }
    const ok = await copyText(formatCopyAllNotes(space.title, noteSpecs));
    if (ok) {
      triggerCopyAllFeedback();
    }
  };

  const handleCopySpecValue = async (spec: ReferenceSpec) => {
    const ok = await copyText(spec.value);
    if (ok) {
      triggerRowCopyFeedback(spec.id);
    }
  };

  const handleCopyWithRoomAndLabel = async (spec: ReferenceSpec) => {
    setOpenMenuSpecId(null);
    const ok = await copyText(`${space.title} — ${spec.label}: ${spec.value}`);
    if (ok) {
      triggerRowCopyFeedback(spec.id);
    }
  };

  const openAddForm = () => {
    setOpenMenuSpecId(null);
    setConfirmDeleteSpecId(null);
    setFormError(null);
    setDraftKind("note");
    setDraftLabel("");
    setDraftValue("");
    setFormMode({ kind: "add" });
  };

  const openEditForm = (spec: ReferenceSpec) => {
    setOpenMenuSpecId(null);
    setConfirmDeleteSpecId(null);
    setFormError(null);
    setDraftKind(spec.kind);
    setDraftLabel(spec.label);
    setDraftValue(spec.value);
    setFormMode({
      kind: "edit",
      specId: spec.id,
      baseline: {
        kind: spec.kind,
        label: spec.label,
        value: spec.value,
        updatedAt: spec.updated_at,
      },
    });
  };

  const closeForm = () => {
    setFormMode({ kind: "closed" });
    setDraftKind("note");
    setDraftLabel("");
    setDraftValue("");
    setFormError(null);
  };

  const handleDiscardAndLoadLatest = () => {
    if (formMode.kind !== "edit" || currentRemoteSpec === undefined) {
      return;
    }
    setDraftKind(currentRemoteSpec.kind);
    setDraftLabel(currentRemoteSpec.label);
    setDraftValue(currentRemoteSpec.value);
    setFormError(null);
    setFormMode({
      kind: "edit",
      specId: currentRemoteSpec.id,
      baseline: {
        kind: currentRemoteSpec.kind,
        label: currentRemoteSpec.label,
        value: currentRemoteSpec.value,
        updatedAt: currentRemoteSpec.updated_at,
      },
    });
  };

  const validateDraft = ():
    | {
        readonly ok: true;
        readonly label: string;
        readonly value: string;
      }
    | { readonly ok: false; readonly message: string } => {
    const trimmedLabel = draftLabel.trim();
    if (trimmedLabel.length === 0) {
      return { ok: false, message: "Label is required." };
    }
    const trimmedValue = draftValue.trim();
    if (trimmedValue.length === 0) {
      return {
        ok: false,
        message: draftKind === "link" ? "URL is required." : "Value is required.",
      };
    }
    if (draftKind === "link") {
      const urlCheck = validateHttpUrl(trimmedValue);
      if (!urlCheck.ok) {
        return {
          ok: false,
          message: "Enter a valid http:// or https:// URL.",
        };
      }
      return { ok: true, label: trimmedLabel, value: urlCheck.value };
    }
    return { ok: true, label: trimmedLabel, value: trimmedValue };
  };

  const handleSave = async (event: React.FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (isSubmitting || remoteDeleted) {
      return;
    }
    const validation = validateDraft();
    if (!validation.ok) {
      setFormError(validation.message);
      return;
    }

    setFormError(null);
    setIsSubmitting(true);
    try {
      let saved = false;
      if (formMode.kind === "add") {
        saved = await addSpaceSpec(space.id, {
          kind: draftKind,
          label: validation.label,
          value: validation.value,
        });
      } else if (formMode.kind === "edit") {
        saved = await updateSpaceSpec(formMode.specId, {
          kind: draftKind,
          label: validation.label,
          value: validation.value,
        });
      }
      if (saved) {
        closeForm();
      } else {
        setFormError("Could not save spec. Please check the fields and try again.");
      }
    } finally {
      setIsSubmitting(false);
    }
  };

  const handleSaveAsNewAfterRemoteDelete = async () => {
    if (isSubmitting) {
      return;
    }
    const validation = validateDraft();
    if (!validation.ok) {
      setFormError(validation.message);
      return;
    }
    setFormError(null);
    setIsSubmitting(true);
    try {
      const saved = await addSpaceSpec(space.id, {
        kind: draftKind,
        label: validation.label,
        value: validation.value,
      });
      if (saved) {
        closeForm();
      } else {
        setFormError("Could not save as a new spec. Please try again.");
      }
    } finally {
      setIsSubmitting(false);
    }
  };

  const handleConfirmDelete = async (specId: EntityId) => {
    const removed = await removeSpaceSpec(specId);
    if (removed) {
      setConfirmDeleteSpecId(null);
    }
  };

  return (
    <section
      className={styles.card}
      aria-label={`Pinned Reference Specs & Links for ${space.title}`}
    >
      <div className={styles.header}>
        <div className={styles.titleRow}>
          <Pin size={16} aria-hidden="true" className={styles.titleIcon} />
          <h3 className={styles.title}>{`Pinned Reference Specs & Links (${specs.length})`}</h3>
        </div>
        <div className={styles.headerActions}>
          {noteSpecs.length > 0 && (
            <>
              <button type="button" className={styles.button} onClick={() => void handleCopyAll()}>
                <Copy size={14} aria-hidden="true" />
                Copy all
              </button>
              <span aria-live="polite" className={styles.liveStatus}>
                {copiedAll ? "Copied all" : ""}
              </span>
            </>
          )}
          <button type="button" className={styles.primaryButton} onClick={openAddForm}>
            <Plus size={14} aria-hidden="true" />+ Add Spec
          </button>
        </div>
      </div>

      {formMode.kind !== "closed" && (
        <form className={styles.form} onSubmit={(event) => void handleSave(event)} noValidate>
          {remoteDeleted && (
            <div className={styles.conflictBanner} role="status">
              <span>This spec was deleted in another tab.</span>
              <div className={styles.conflictActions}>
                <button
                  type="button"
                  className={styles.primaryButton}
                  disabled={isSubmitting}
                  onClick={() => void handleSaveAsNewAfterRemoteDelete()}
                >
                  Save as new spec
                </button>
                <button type="button" className={styles.button} onClick={closeForm}>
                  Close editor
                </button>
              </div>
            </div>
          )}

          {hasRemoteConflict && (
            <div className={styles.conflictBanner} role="status">
              <span>This spec was updated in another tab while you were editing.</span>
              <div className={styles.conflictActions}>
                <button
                  type="button"
                  className={styles.button}
                  onClick={handleDiscardAndLoadLatest}
                >
                  Discard & Load Latest
                </button>
              </div>
            </div>
          )}

          <fieldset className={styles.kindToggle} aria-label="Spec type">
            <button
              type="button"
              aria-pressed={draftKind === "note"}
              className={`${styles.kindButton} ${draftKind === "note" ? styles.kindButtonActive : ""}`}
              onClick={() => {
                setDraftKind("note");
                setFormError(null);
              }}
            >
              <FileText size={14} aria-hidden="true" />
              Text / Measurement
            </button>
            <button
              type="button"
              aria-pressed={draftKind === "link"}
              className={`${styles.kindButton} ${draftKind === "link" ? styles.kindButtonActive : ""}`}
              onClick={() => {
                setDraftKind("link");
                setFormError(null);
              }}
            >
              <Link2 size={14} aria-hidden="true" />
              External Link
            </button>
          </fieldset>

          <div className={styles.field}>
            <label htmlFor={labelInputId} className={styles.fieldLabel}>
              Label
            </label>
            <input
              id={labelInputId}
              type="text"
              className={styles.input}
              value={draftLabel}
              onChange={(event) => {
                setDraftLabel(event.target.value);
                if (formError !== null) {
                  setFormError(null);
                }
              }}
              placeholder={
                draftKind === "note" ? "e.g., Shower glass dimensions" : "e.g., Fixture spec sheet"
              }
            />
          </div>

          <div className={styles.field}>
            <label htmlFor={valueInputId} className={styles.fieldLabel}>
              {draftKind === "link" ? "URL" : "Value"}
            </label>
            {draftKind === "note" ? (
              <textarea
                id={valueInputId}
                className={styles.textarea}
                value={draftValue}
                onChange={(event) => {
                  setDraftValue(event.target.value);
                  if (formError !== null) {
                    setFormError(null);
                  }
                }}
                placeholder="e.g., 142cm x 210cm, tempered 8mm"
              />
            ) : (
              <input
                id={valueInputId}
                type="text"
                inputMode="url"
                className={styles.input}
                value={draftValue}
                onChange={(event) => {
                  setDraftValue(event.target.value);
                  if (formError !== null) {
                    setFormError(null);
                  }
                }}
                placeholder="https://example.com/spec-sheet"
              />
            )}
          </div>

          {canSuggestHttps && (
            <div className={styles.quickFixBanner}>
              <span>Links need http:// or https:// to open safely.</span>
              <button
                type="button"
                className={styles.button}
                onClick={() => {
                  setDraftValue(`https://${trimmedDraftValue}`);
                  setFormError(null);
                }}
              >
                Add https://
              </button>
            </div>
          )}

          {formError !== null && (
            <div className={styles.errorBanner} role="alert">
              {formError}
            </div>
          )}

          <div className={styles.formActions}>
            <button type="button" className={styles.button} onClick={closeForm}>
              Cancel
            </button>
            {!remoteDeleted && (
              <button type="submit" className={styles.primaryButton} disabled={isSubmitting}>
                Save
              </button>
            )}
          </div>
        </form>
      )}

      {specs.length === 0 && formMode.kind === "closed" ? (
        <div className={styles.emptyState}>
          <p className={styles.emptyText}>
            Pin room dimensions, paint codes, circuit maps, or external links here so every task in
            this room can preview them without duplicating notes.
          </p>
          <button type="button" className={styles.button} onClick={openAddForm}>
            <Plus size={14} aria-hidden="true" />+ Add Spec
          </button>
        </div>
      ) : (
        specs.length > 0 && (
          <ul className={styles.list}>
            {specs.map((spec) => {
              const isMenuOpen = openMenuSpecId === spec.id;
              const isConfirmingDelete = confirmDeleteSpecId === spec.id;
              const isCopied = copiedSpecId === spec.id;
              const validatedUrl = spec.kind === "link" ? validateHttpUrl(spec.value) : null;

              return (
                <li key={spec.id} className={styles.row}>
                  <div className={styles.rowMain}>
                    <div className={styles.rowBody}>
                      <span className={styles.specLabel}>{spec.label}</span>
                      {spec.kind === "note" ? (
                        <p className={styles.specValue}>{spec.value}</p>
                      ) : validatedUrl?.ok ? (
                        <a
                          href={validatedUrl.value}
                          target="_blank"
                          rel="noopener noreferrer"
                          className={styles.specLink}
                        >
                          <span>{spec.value}</span>
                          <ExternalLink size={13} aria-hidden="true" />
                        </a>
                      ) : (
                        <span className={styles.unsafeLinkText}>{spec.value}</span>
                      )}
                    </div>

                    <div className={styles.rowActions}>
                      <span aria-live="polite" className={styles.rowFeedback}>
                        {isCopied ? "Copied" : ""}
                      </span>

                      <button
                        type="button"
                        className={styles.button}
                        onClick={() => void handleCopySpecValue(spec)}
                      >
                        {isCopied ? (
                          <Check size={14} aria-hidden="true" />
                        ) : (
                          <Copy size={14} aria-hidden="true" />
                        )}
                        {spec.kind === "link" ? "Copy URL" : "Copy"}
                      </button>

                      <button
                        type="button"
                        className={styles.iconButton}
                        aria-label={`More actions for ${spec.label}`}
                        aria-haspopup="menu"
                        aria-expanded={isMenuOpen}
                        onClick={() => {
                          setConfirmDeleteSpecId(null);
                          setOpenMenuSpecId((prev) => (prev === spec.id ? null : spec.id));
                        }}
                      >
                        <MoreHorizontal size={16} aria-hidden="true" />
                      </button>

                      {isMenuOpen && (
                        <div className={styles.menuPopover} role="menu">
                          {spec.kind === "note" && (
                            <button
                              type="button"
                              role="menuitem"
                              className={styles.menuItem}
                              onClick={() => void handleCopyWithRoomAndLabel(spec)}
                            >
                              <Copy size={14} aria-hidden="true" />
                              Copy with room & label
                            </button>
                          )}
                          <button
                            type="button"
                            role="menuitem"
                            className={styles.menuItem}
                            onClick={() => openEditForm(spec)}
                          >
                            <Pencil size={14} aria-hidden="true" />
                            Edit
                          </button>
                          <button
                            type="button"
                            role="menuitem"
                            className={`${styles.menuItem} ${styles.menuItemDanger}`}
                            onClick={() => {
                              setOpenMenuSpecId(null);
                              setConfirmDeleteSpecId(spec.id);
                            }}
                          >
                            <Trash2 size={14} aria-hidden="true" />
                            Delete
                          </button>
                        </div>
                      )}
                    </div>
                  </div>

                  {isConfirmingDelete && (
                    <section
                      className={styles.confirmDeleteBar}
                      aria-label={`Confirm delete ${spec.label}`}
                    >
                      <span className={styles.confirmDeleteText}>Confirm delete?</span>
                      <div className={styles.confirmDeleteActions}>
                        <button
                          type="button"
                          className={styles.dangerButton}
                          onClick={() => void handleConfirmDelete(spec.id)}
                        >
                          Delete
                        </button>
                        <button
                          type="button"
                          className={styles.button}
                          onClick={() => setConfirmDeleteSpecId(null)}
                        >
                          Cancel
                        </button>
                      </div>
                    </section>
                  )}
                </li>
              );
            })}
          </ul>
        )
      )}
    </section>
  );
}

import { AlertTriangle, ArrowLeft, Copy, X } from "lucide-react";
import type React from "react";
import { useState } from "react";
import { useCasaOpsApp } from "../../state/context";
import styles from "../EntityInspectionDrawer.module.css";
import type { ContactDraftState, TextDraftState } from "./inspectorHelpers";

export interface InspectorDeletedRecoveryProps {
  readonly drawerRef: React.RefObject<HTMLDivElement | null>;
  readonly isDesktop: boolean;
  readonly isExpanded: boolean;
  readonly previousEntityTitle: string;
  readonly hasRefinementClearance: boolean;
  readonly titleEditor: TextDraftState | null;
  readonly descEditor: TextDraftState | null;
  readonly notesEditor: TextDraftState | null;
  readonly contactEditor: ContactDraftState | null;
  readonly timelineDraftText: string;
}

export function InspectorDeletedRecovery({
  drawerRef,
  isDesktop,
  isExpanded,
  previousEntityTitle,
  hasRefinementClearance,
  titleEditor,
  descEditor,
  notesEditor,
  contactEditor,
  timelineDraftText,
}: InspectorDeletedRecoveryProps): React.JSX.Element {
  const {
    drawerStack,
    errorNotice,
    dismissErrorNotice,
    popInspectEntity,
    closeInspectEntity,
    copyText,
  } = useCasaOpsApp();
  const [copiedRecovery, setCopiedRecovery] = useState(false);

  const hasTimelineDraftText = timelineDraftText.trim() !== "";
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

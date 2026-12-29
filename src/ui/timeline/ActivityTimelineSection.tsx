import type React from "react";
import { useEffect, useId, useMemo, useRef, useState } from "react";
import {
  type EntityId,
  type EntityType,
  getContactAggregatedTimeline,
  type TimelineEntry,
} from "../../domain";
import { ENTITY_TYPE_LABELS } from "../format/labels";
import { useCasaOpsApp, useIsDesktop } from "../state/context";
import styles from "./ActivityTimelineSection.module.css";
import {
  formatTimelineDisplay,
  formatTimelineTimestamp,
  orderEntityTimeline,
} from "./timelineFormatting";

export interface ActivityTimelineSectionProps {
  readonly entityId: EntityId;
  readonly entityType: EntityType;
  readonly entityTitle: string;
  readonly onDirtyChange?: (dirty: boolean) => void;
  readonly onDraftTextChange?: (draftText: string) => void;
  readonly composerAccessorySlot?: React.ReactNode;
  readonly entryFooterSlot?: (entryId: EntityId) => React.ReactNode;
}

type ContactTimelineMode = "all_linked" | "direct_only";
type TimelineKindFilter = "all" | "notes_only";

interface RenderableTimelineRow {
  readonly entry: TimelineEntry;
  readonly sourceEntityId: EntityId | null;
  readonly sourceEntityType: EntityType | null;
  readonly sourceEntityTitle: string | null;
  readonly isDirect: boolean;
}

const PAGE_SIZE = 20;
const MAX_COMPOSER_LINES = 4;

function getDraftValue(drafts: Readonly<Record<EntityId, string>>, entityId: EntityId): string {
  return Object.hasOwn(drafts, entityId) ? (drafts[entityId] ?? "") : "";
}

function getComposerPlaceholder(entityType: EntityType, entityTitle: string): string {
  switch (entityType) {
    case "contact":
      return `Log a call, quote, message, or note for ${entityTitle}…`;
    case "gate":
      return "Log an approval update, ticket reply, or status check…";
    case "task":
    case "deliverable":
    case "space":
    case "bundle":
    case "fixture":
      return "Add an update, measurement note, or comment…";
  }
}

function getPermanenceCue(entityType: EntityType, entityTitle: string): string {
  const base = "Notes lock after Undo — post a follow-up note to correct later.";
  if (entityType === "contact") {
    return `Posts a direct note on ${entityTitle}. ${base}`;
  }
  return base;
}

export function ActivityTimelineSection({
  entityId,
  entityType,
  entityTitle,
  onDirtyChange,
  onDraftTextChange,
  composerAccessorySlot,
  entryFooterSlot,
}: ActivityTimelineSectionProps): React.JSX.Element {
  const {
    graph,
    clock,
    errorNotice,
    addNoteToEntity,
    pushInspectEntity,
    restoredTimelineDraft,
    clearRestoredTimelineDraft,
  } = useCasaOpsApp();
  const isDesktop = useIsDesktop();

  const [draftsByEntityId, setDraftsByEntityId] = useState<Record<EntityId, string>>({});
  const [contactMode, setContactMode] = useState<ContactTimelineMode>("all_linked");
  const [entryFilter, setEntryFilter] = useState<TimelineKindFilter>("all");
  const [visibleCount, setVisibleCount] = useState<number>(PAGE_SIZE);
  const [expandedEntryIds, setExpandedEntryIds] = useState<ReadonlySet<EntityId>>(
    () => new Set<EntityId>(),
  );
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [submitFailed, setSubmitFailed] = useState(false);
  const [submitError, setSubmitError] = useState<string | null>(null);

  const textareaRef = useRef<HTMLTextAreaElement | null>(null);
  const previousEntityIdRef = useRef<EntityId>(entityId);

  const helperId = useId();
  const errorId = useId();

  const draftText = getDraftValue(draftsByEntityId, entityId);
  const isDirty = draftText.trim().length > 0;

  // Reset pagination, filters, expanded chips, and transient errors when switching inspected entity
  useEffect(() => {
    if (previousEntityIdRef.current !== entityId) {
      previousEntityIdRef.current = entityId;
      setContactMode("all_linked");
      setEntryFilter("all");
      setVisibleCount(PAGE_SIZE);
      setExpandedEntryIds(new Set());
      setSubmitFailed(false);
      setSubmitError(null);
    }
  }, [entityId]);

  const onDirtyChangeRef = useRef(onDirtyChange);
  onDirtyChangeRef.current = onDirtyChange;

  // Notify parent drawer about dirty-draft status and text
  useEffect(() => {
    onDirtyChange?.(isDirty);
  }, [isDirty, onDirtyChange]);

  useEffect(() => {
    return () => {
      onDirtyChangeRef.current?.(false);
    };
  }, []);

  useEffect(() => {
    onDraftTextChange?.(draftText);
  }, [draftText, onDraftTextChange]);

  // Watch Undo restore signal for this entity
  useEffect(() => {
    if (restoredTimelineDraft !== null && restoredTimelineDraft.entityId === entityId) {
      setDraftsByEntityId((prev) => ({
        ...prev,
        [entityId]: restoredTimelineDraft.text,
      }));
      setSubmitFailed(false);
      setSubmitError(null);
      textareaRef.current?.focus();
      clearRestoredTimelineDraft();
    }
  }, [restoredTimelineDraft, entityId, clearRestoredTimelineDraft]);

  // Auto-grow composer textarea up to 4 lines
  useEffect(() => {
    const el = textareaRef.current;
    if (el === null) {
      return;
    }
    // Keep draftText as an explicit dependency signal for height recalculation
    void draftText;
    el.style.height = "auto";
    if (el.scrollHeight > 0) {
      const computed =
        typeof window !== "undefined" && typeof window.getComputedStyle === "function"
          ? window.getComputedStyle(el)
          : null;
      const lineHeight = computed !== null ? Number.parseFloat(computed.lineHeight) : Number.NaN;
      const paddingTop = computed !== null ? Number.parseFloat(computed.paddingTop) : Number.NaN;
      const paddingBottom =
        computed !== null ? Number.parseFloat(computed.paddingBottom) : Number.NaN;
      const resolvedLineHeight = Number.isFinite(lineHeight) ? lineHeight : 21;
      const resolvedPadding =
        (Number.isFinite(paddingTop) ? paddingTop : 8) +
        (Number.isFinite(paddingBottom) ? paddingBottom : 8);
      const maxHeight = Math.ceil(resolvedLineHeight * MAX_COMPOSER_LINES + resolvedPadding);
      el.style.height = `${Math.min(el.scrollHeight, maxHeight)}px`;
    }
  }, [draftText]);

  const { rows, allLinkedCount } = useMemo((): {
    readonly rows: readonly RenderableTimelineRow[];
    readonly allLinkedCount: number;
  } => {
    if (entityType === "contact") {
      const activeResult = getContactAggregatedTimeline(graph, entityId, contactMode);
      const activeItems = activeResult.ok ? activeResult.value : [];
      const mapped: RenderableTimelineRow[] = activeItems.map((item) => ({
        entry: item.entry,
        sourceEntityId: item.source_entity_id,
        sourceEntityType: item.source_entity_type,
        sourceEntityTitle: item.source_entity_title,
        isDirect: item.is_direct,
      }));

      let linkedTotal = mapped.length;
      if (contactMode === "direct_only") {
        const allLinkedResult = getContactAggregatedTimeline(graph, entityId, "all_linked");
        linkedTotal = allLinkedResult.ok ? allLinkedResult.value.length : 0;
      }

      return { rows: mapped, allLinkedCount: linkedTotal };
    }

    const ordered = orderEntityTimeline(graph.timeline, entityId);
    return {
      rows: ordered.map((entry) => ({
        entry,
        sourceEntityId: null,
        sourceEntityType: null,
        sourceEntityTitle: null,
        isDirect: true,
      })),
      allLinkedCount: ordered.length,
    };
  }, [graph, entityId, entityType, contactMode]);

  const { noteCount, systemCount } = useMemo(() => {
    let notes = 0;
    let systems = 0;
    for (const row of rows) {
      if (row.entry.kind === "note") {
        notes += 1;
      } else {
        systems += 1;
      }
    }
    return { noteCount: notes, systemCount: systems };
  }, [rows]);

  const showFilterPill =
    (noteCount > 0 && systemCount > 0) || (entryFilter === "notes_only" && systemCount > 0);

  const filteredRows = useMemo(() => {
    if (entryFilter === "notes_only") {
      return rows.filter((row) => row.entry.kind === "note");
    }
    return rows;
  }, [rows, entryFilter]);

  const visibleRows = filteredRows.slice(0, visibleCount);
  const remainingCount = filteredRows.length - visibleRows.length;

  const nowIso = clock();
  const timezoneOffsetMinutes = new Date().getTimezoneOffset();

  const handleDraftChange = (event: React.ChangeEvent<HTMLTextAreaElement>): void => {
    const nextValue = event.target.value;
    setDraftsByEntityId((prev) => ({
      ...prev,
      [entityId]: nextValue,
    }));
    if (submitFailed) {
      setSubmitFailed(false);
    }
    if (submitError !== null) {
      setSubmitError(null);
    }
  };

  const submitDraft = async (): Promise<void> => {
    const trimmed = draftText.trim();
    if (trimmed.length === 0 || isSubmitting) {
      return;
    }

    setIsSubmitting(true);
    setSubmitFailed(false);
    setSubmitError(null);
    try {
      const ok = await addNoteToEntity(entityId, trimmed, { source: "timeline" });
      if (ok) {
        setDraftsByEntityId((prev) => ({
          ...prev,
          [entityId]: "",
        }));
      } else {
        setSubmitFailed(true);
      }
    } catch (error) {
      const message =
        error instanceof Error && error.message.trim().length > 0
          ? error.message
          : "Could not save note. Please try again.";
      setSubmitError(message);
    } finally {
      setIsSubmitting(false);
    }
  };

  const handleFormSubmit = (event: React.FormEvent<HTMLFormElement>): void => {
    event.preventDefault();
    void submitDraft();
  };

  const handleTextareaKeyDown = (event: React.KeyboardEvent<HTMLTextAreaElement>): void => {
    if (event.key === "Escape") {
      event.preventDefault();
      event.stopPropagation();
      event.nativeEvent.stopPropagation();
      event.currentTarget.blur();
      return;
    }

    if (isDesktop && (event.metaKey || event.ctrlKey) && event.key === "Enter") {
      event.preventDefault();
      void submitDraft();
    }
  };

  const handleContactModeChange = (nextMode: ContactTimelineMode): void => {
    if (nextMode === contactMode) {
      return;
    }
    setContactMode(nextMode);
    setEntryFilter("all");
    setVisibleCount(PAGE_SIZE);
  };

  const handleFilterChange = (nextFilter: TimelineKindFilter): void => {
    if (nextFilter === entryFilter) {
      return;
    }
    setEntryFilter(nextFilter);
    setVisibleCount(PAGE_SIZE);
  };

  const handleExpandDiscoveryEntry = (entryId: EntityId): void => {
    setExpandedEntryIds((prev) => {
      const next = new Set(prev);
      next.add(entryId);
      return next;
    });
  };

  const displayedError =
    submitError ??
    (submitFailed ? (errorNotice ?? "Could not save note. Please try again.") : null);
  const describedBy = displayedError !== null ? `${helperId} ${errorId}` : helperId;

  return (
    <section className={styles.section} aria-label="Activity Timeline">
      <form className={styles.composerForm} onSubmit={handleFormSubmit} noValidate>
        <div className={styles.composerRow}>
          <textarea
            ref={textareaRef}
            className={styles.textarea}
            rows={1}
            value={draftText}
            onChange={handleDraftChange}
            onKeyDown={handleTextareaKeyDown}
            placeholder={getComposerPlaceholder(entityType, entityTitle)}
            aria-label={
              entityType === "contact"
                ? `Add direct note for ${entityTitle}`
                : `Add activity note for ${entityTitle}`
            }
            aria-describedby={describedBy}
            aria-invalid={displayedError !== null ? true : undefined}
          />
          <button
            type="submit"
            className={styles.postButton}
            disabled={draftText.trim().length === 0 || isSubmitting}
          >
            Post
          </button>
        </div>

        {composerAccessorySlot !== undefined && composerAccessorySlot !== null ? (
          <div className={styles.composerAccessory}>{composerAccessorySlot}</div>
        ) : null}

        <p id={helperId} className={styles.permanenceCue}>
          {getPermanenceCue(entityType, entityTitle)}
        </p>

        {displayedError !== null ? (
          <p id={errorId} role="alert" className={styles.errorAlert}>
            {displayedError}
          </p>
        ) : null}
      </form>

      {entityType === "contact" || showFilterPill ? (
        <div className={styles.controlsRow}>
          {entityType === "contact" ? (
            <div className={styles.tabList} role="tablist" aria-label="Contact activity scope">
              <button
                type="button"
                role="tab"
                className={styles.tabButton}
                aria-selected={contactMode === "all_linked"}
                onClick={() => handleContactModeChange("all_linked")}
              >
                All Linked Activity
              </button>
              <button
                type="button"
                role="tab"
                className={styles.tabButton}
                aria-selected={contactMode === "direct_only"}
                onClick={() => handleContactModeChange("direct_only")}
              >
                Direct Notes Only
              </button>
            </div>
          ) : null}

          {showFilterPill ? (
            <fieldset className={styles.filterGroup} aria-label="Filter activity type">
              <button
                type="button"
                className={`${styles.filterPill} ${entryFilter === "all" ? styles.filterPillActive : ""}`}
                aria-pressed={entryFilter === "all"}
                onClick={() => handleFilterChange("all")}
              >
                All
              </button>
              <button
                type="button"
                className={`${styles.filterPill} ${entryFilter === "notes_only" ? styles.filterPillActive : ""}`}
                aria-pressed={entryFilter === "notes_only"}
                onClick={() => handleFilterChange("notes_only")}
              >
                Notes only
              </button>
            </fieldset>
          ) : null}
        </div>
      ) : null}

      {entityType === "contact" ? (
        <p className={styles.scopeCaption}>
          {contactMode === "all_linked" ? (
            <>
              Directly linked items only — open any{" "}
              <code className={styles.inlineCode}>{"via <Bundle>"}</code> task for its own history,
              or tap <strong>Pin to contact</strong> to include its updates here.
            </>
          ) : (
            `Notes saved directly on ${entityTitle} only.`
          )}
        </p>
      ) : null}

      {filteredRows.length === 0 ? (
        <div className={styles.emptyState}>
          {entryFilter === "notes_only" && systemCount > 0 ? (
            <p className={styles.emptyStateText}>
              No written notes yet —{" "}
              <button
                type="button"
                className={styles.inlineLinkButton}
                onClick={() => handleFilterChange("all")}
              >
                switch to All
              </button>{" "}
              to see {systemCount} {systemCount === 1 ? "status update" : "status updates"}.
            </p>
          ) : entityType === "contact" && contactMode === "direct_only" ? (
            <>
              <p className={styles.emptyStateText}>No direct notes on {entityTitle} yet.</p>
              {allLinkedCount > 0 ? (
                <button
                  type="button"
                  className={styles.inlineActionButton}
                  onClick={() => handleContactModeChange("all_linked")}
                >
                  View {allLinkedCount} {allLinkedCount === 1 ? "update" : "updates"} from linked
                  items
                </button>
              ) : null}
            </>
          ) : entityType === "contact" ? (
            <p className={styles.emptyStateText}>
              No updates yet — log a call, quote, or note above.
            </p>
          ) : (
            <p className={styles.emptyStateText}>
              No activity yet — post a note above to start the timeline.
            </p>
          )}
        </div>
      ) : (
        <>
          <ol className={styles.entryList}>
            {visibleRows.map((row) => {
              const { entry, sourceEntityId, sourceEntityType, sourceEntityTitle } = row;
              const display = formatTimelineDisplay(entry, graph);
              const isDiscoveryExpanded =
                entry.kind === "system" && entry.event.type === "discovery_expanded";
              const isExpanded = expandedEntryIds.has(entry.id);
              const visibleChips = isExpanded
                ? [...display.chips, ...display.overflowChips]
                : display.chips;
              const showChipsRow =
                visibleChips.length > 0 || (isDiscoveryExpanded && display.deletedCount > 0);
              const footerNode = entryFooterSlot?.(entry.id);

              return (
                <li
                  key={entry.id}
                  className={`${styles.entryCard} ${display.kind === "system" ? styles.entryCardSystem : ""}`}
                >
                  <div className={styles.entryHeader}>
                    {entityType === "contact" ? (
                      row.isDirect ? (
                        <span className={styles.directTag}>Direct note</span>
                      ) : sourceEntityId !== null &&
                        sourceEntityType !== null &&
                        sourceEntityTitle !== null ? (
                        <button
                          type="button"
                          className={styles.sourceChip}
                          onClick={() => pushInspectEntity(sourceEntityId)}
                        >
                          {ENTITY_TYPE_LABELS[sourceEntityType]} · {sourceEntityTitle}
                        </button>
                      ) : null
                    ) : null}

                    <time
                      className={styles.timestamp}
                      dateTime={entry.created_at}
                      title={entry.created_at}
                    >
                      {formatTimelineTimestamp(entry.created_at, nowIso, timezoneOffsetMinutes)}
                    </time>
                  </div>

                  <p
                    className={`${styles.entryBody} ${display.kind === "system" ? styles.entryBodySystem : ""}`}
                  >
                    {display.text}
                  </p>

                  {showChipsRow ? (
                    <div className={styles.chipsRow}>
                      {visibleChips.map((chip) => (
                        <button
                          key={chip.id}
                          type="button"
                          className={styles.entityChip}
                          title={`${ENTITY_TYPE_LABELS[chip.entityType]}: ${chip.label}`}
                          onClick={() => pushInspectEntity(chip.id)}
                        >
                          {chip.label}
                        </button>
                      ))}

                      {!isExpanded && display.overflowChips.length > 0 ? (
                        <button
                          type="button"
                          className={styles.overflowButton}
                          onClick={() => handleExpandDiscoveryEntry(entry.id)}
                        >
                          +{display.overflowChips.length} more
                        </button>
                      ) : null}

                      {isDiscoveryExpanded && display.deletedCount > 0 ? (
                        <span className={styles.deletedTag}>({display.deletedCount} deleted)</span>
                      ) : null}
                    </div>
                  ) : null}

                  {footerNode !== undefined && footerNode !== null ? (
                    <div className={styles.entryFooter}>{footerNode}</div>
                  ) : null}
                </li>
              );
            })}
          </ol>

          {remainingCount > 0 ? (
            <button
              type="button"
              className={styles.paginationButton}
              onClick={() => setVisibleCount((prev) => prev + PAGE_SIZE)}
            >
              Show older updates ({remainingCount} more)
            </button>
          ) : null}
        </>
      )}
    </section>
  );
}

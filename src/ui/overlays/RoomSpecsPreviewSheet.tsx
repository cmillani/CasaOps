import { ArrowUpRight, Check, Copy, ExternalLink, X } from "lucide-react";
import type React from "react";
import { useEffect, useId, useMemo, useRef, useState } from "react";
import {
  type CasaOpsGraph,
  type EntityId,
  getOwnRecordValue,
  getTaskInheritedSpaceSpecs,
  type ReferenceSpec,
  type SpaceSpecSource,
  validateHttpUrl,
} from "../../domain";
import { getDeliverableDirectSpaceSpecs } from "../explore/sessionState";
import { useCasaOpsApp } from "../state/context";
import styles from "./RoomSpecsPreviewSheet.module.css";

interface GroupedRoomSpecs {
  readonly spaceId: EntityId;
  readonly spaceTitle: string;
  readonly sourceHint: string | null;
  readonly specs: readonly ReferenceSpec[];
}

const FOCUSABLE_SELECTOR =
  'button:not([disabled]), a[href], input:not([disabled]), textarea:not([disabled]), select:not([disabled]), [tabindex]:not([tabindex="-1"])';
const FEEDBACK_RESET_MS = 2000;

function resolveTaskSpaceSourceHint(
  graph: CasaOpsGraph,
  taskId: EntityId,
  spaceId: EntityId,
  source: SpaceSpecSource,
): string | null {
  switch (source) {
    case "direct_space":
      return null;
    case "parent_task": {
      const visited = new Set<EntityId>([taskId]);
      let currentId = getOwnRecordValue(graph.tasks, taskId)?.parent_id ?? null;
      while (currentId !== null && !visited.has(currentId)) {
        visited.add(currentId);
        const hasSpace = graph.edges.in_space.some(
          (edge) => edge.entity_id === currentId && edge.space_id === spaceId,
        );
        const ancestor = getOwnRecordValue(graph.tasks, currentId);
        if (hasSpace && ancestor !== undefined) {
          return `via ${ancestor.title}`;
        }
        currentId = ancestor?.parent_id ?? null;
      }
      return "via parent task";
    }
    case "fulfilled_deliverable": {
      for (const edge of graph.edges.fulfills) {
        if (edge.task_id !== taskId) {
          continue;
        }
        const inSpace = graph.edges.in_space.some(
          (spaceEdge) =>
            spaceEdge.entity_id === edge.deliverable_id && spaceEdge.space_id === spaceId,
        );
        if (inSpace) {
          const deliverable = getOwnRecordValue(graph.deliverables, edge.deliverable_id);
          if (deliverable !== undefined) {
            return `via ${deliverable.title}`;
          }
        }
      }
      return "via deliverable";
    }
    case "dependent_deliverable": {
      for (const edge of graph.edges.depends_on) {
        if (edge.to_id !== taskId) {
          continue;
        }
        const inSpace = graph.edges.in_space.some(
          (spaceEdge) => spaceEdge.entity_id === edge.from_id && spaceEdge.space_id === spaceId,
        );
        if (inSpace) {
          const deliverable = getOwnRecordValue(graph.deliverables, edge.from_id);
          if (deliverable !== undefined) {
            return `via ${deliverable.title}`;
          }
        }
      }
      return "via dependent deliverable";
    }
    case "bundle_deliverable": {
      const taskBundleIds = new Set<EntityId>();
      for (const edge of graph.edges.in_bundle) {
        if (edge.entity_id === taskId) {
          taskBundleIds.add(edge.bundle_id);
        }
      }
      for (const bundleId of taskBundleIds) {
        const hasDeliverableInSpace = graph.edges.in_bundle.some((bundleEdge) => {
          if (bundleEdge.bundle_id !== bundleId) {
            return false;
          }
          if (getOwnRecordValue(graph.deliverables, bundleEdge.entity_id) === undefined) {
            return false;
          }
          return graph.edges.in_space.some(
            (spaceEdge) =>
              spaceEdge.entity_id === bundleEdge.entity_id && spaceEdge.space_id === spaceId,
          );
        });
        if (hasDeliverableInSpace) {
          const bundle = getOwnRecordValue(graph.bundles, bundleId);
          if (bundle !== undefined) {
            return `via ${bundle.title}`;
          }
        }
      }
      return "via bundle";
    }
  }
}

function formatRoomNotes(spaceTitle: string, specs: readonly ReferenceSpec[]): string {
  const noteLines = specs
    .filter((spec) => spec.kind === "note")
    .map((spec) => `- ${spec.label}: ${spec.value}`);
  return `${spaceTitle}\n${noteLines.join("\n")}`;
}

export function RoomSpecsPreviewSheet(): React.JSX.Element | null {
  const {
    specsPreviewTarget,
    closeSpecsPreview,
    graph,
    copyText,
    pushInspectEntity,
    inspectEntity,
    drawerStack,
  } = useCasaOpsApp();

  const titleId = useId();
  const dialogRef = useRef<HTMLDivElement | null>(null);
  const feedbackTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const [feedbackKey, setFeedbackKey] = useState<string | null>(null);

  const targetTitle = useMemo(() => {
    if (specsPreviewTarget === null) {
      return null;
    }
    if (specsPreviewTarget.entityType === "task") {
      return getOwnRecordValue(graph.tasks, specsPreviewTarget.entityId)?.title ?? null;
    }
    return getOwnRecordValue(graph.deliverables, specsPreviewTarget.entityId)?.title ?? null;
  }, [graph.tasks, graph.deliverables, specsPreviewTarget]);

  const groups: readonly GroupedRoomSpecs[] = useMemo(() => {
    if (specsPreviewTarget === null) {
      return [];
    }

    const bySpace = new Map<
      EntityId,
      {
        readonly spaceId: EntityId;
        readonly spaceTitle: string;
        readonly sourceHint: string | null;
        readonly specs: ReferenceSpec[];
      }
    >();

    if (specsPreviewTarget.entityType === "task") {
      const inherited = getTaskInheritedSpaceSpecs(graph, specsPreviewTarget.entityId);
      if (!inherited.ok) {
        return [];
      }
      for (const item of inherited.value) {
        const existing = bySpace.get(item.space_id);
        if (existing !== undefined) {
          existing.specs.push(item.spec);
        } else {
          bySpace.set(item.space_id, {
            spaceId: item.space_id,
            spaceTitle: item.space_title,
            sourceHint: resolveTaskSpaceSourceHint(
              graph,
              specsPreviewTarget.entityId,
              item.space_id,
              item.source,
            ),
            specs: [item.spec],
          });
        }
      }
    } else {
      const directSpecs = getDeliverableDirectSpaceSpecs(graph, specsPreviewTarget.entityId);
      for (const item of directSpecs) {
        const existing = bySpace.get(item.spaceId);
        if (existing !== undefined) {
          existing.specs.push(item.spec);
        } else {
          bySpace.set(item.spaceId, {
            spaceId: item.spaceId,
            spaceTitle: item.spaceTitle,
            sourceHint: null,
            specs: [item.spec],
          });
        }
      }
    }

    return Array.from(bySpace.values());
  }, [graph, specsPreviewTarget]);

  const roomsWithNotes = useMemo(
    () => groups.filter((group) => group.specs.some((spec) => spec.kind === "note")),
    [groups],
  );

  // Focus trap, focus restore, and Escape dismissal
  useEffect(() => {
    if (specsPreviewTarget === null || targetTitle === null) {
      return undefined;
    }

    const previouslyFocused =
      document.activeElement instanceof HTMLElement ? document.activeElement : null;

    const dialogEl = dialogRef.current;
    if (dialogEl !== null) {
      const firstFocusable = dialogEl.querySelector<HTMLElement>(FOCUSABLE_SELECTOR);
      firstFocusable?.focus();
    }

    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        event.preventDefault();
        closeSpecsPreview();
        return;
      }
      if (event.key === "Tab" && dialogRef.current !== null) {
        const focusables = Array.from(
          dialogRef.current.querySelectorAll<HTMLElement>(FOCUSABLE_SELECTOR),
        );
        if (focusables.length === 0) {
          return;
        }
        const first = focusables[0];
        const last = focusables[focusables.length - 1];
        if (first === undefined || last === undefined) {
          return;
        }
        if (event.shiftKey) {
          if (
            document.activeElement === first ||
            !dialogRef.current.contains(document.activeElement)
          ) {
            event.preventDefault();
            last.focus();
          }
        } else if (
          document.activeElement === last ||
          !dialogRef.current.contains(document.activeElement)
        ) {
          event.preventDefault();
          first.focus();
        }
      }
    };

    window.addEventListener("keydown", handleKeyDown);
    return () => {
      window.removeEventListener("keydown", handleKeyDown);
      previouslyFocused?.focus();
    };
  }, [specsPreviewTarget, targetTitle, closeSpecsPreview]);

  useEffect(() => {
    return () => {
      if (feedbackTimerRef.current !== null) {
        clearTimeout(feedbackTimerRef.current);
      }
    };
  }, []);

  if (specsPreviewTarget === null || targetTitle === null) {
    return null;
  }

  const showFeedback = (key: string) => {
    setFeedbackKey(key);
    if (feedbackTimerRef.current !== null) {
      clearTimeout(feedbackTimerRef.current);
    }
    feedbackTimerRef.current = setTimeout(() => {
      setFeedbackKey((prev) => (prev === key ? null : prev));
      feedbackTimerRef.current = null;
    }, FEEDBACK_RESET_MS);
  };

  const handleCopyAllRooms = async () => {
    if (roomsWithNotes.length === 0) {
      return;
    }
    const payload = roomsWithNotes
      .map((group) => formatRoomNotes(group.spaceTitle, group.specs))
      .join("\n\n");
    const ok = await copyText(payload);
    if (ok) {
      showFeedback("all");
    }
  };

  const handleCopyRoomAll = async (group: GroupedRoomSpecs) => {
    const payload = formatRoomNotes(group.spaceTitle, group.specs);
    const ok = await copyText(payload);
    if (ok) {
      showFeedback(`room:${group.spaceId}`);
    }
  };

  const handleCopyValue = async (spec: ReferenceSpec) => {
    const ok = await copyText(spec.value);
    if (ok) {
      showFeedback(`spec:${spec.id}`);
    }
  };

  const handleCopyWithRoomAndLabel = async (spaceTitle: string, spec: ReferenceSpec) => {
    const ok = await copyText(`${spaceTitle} — ${spec.label}: ${spec.value}`);
    if (ok) {
      showFeedback(`spec-full:${spec.id}`);
    }
  };

  const handleOpenSpace = (spaceId: EntityId) => {
    if (drawerStack.length > 0) {
      pushInspectEntity(spaceId);
    } else {
      inspectEntity(spaceId);
    }
    closeSpecsPreview();
  };

  return (
    <div className={styles.backdrop}>
      <button
        type="button"
        tabIndex={-1}
        aria-label="Dismiss Room Specs Preview"
        className={styles.scrim}
        onClick={closeSpecsPreview}
      />
      <div
        ref={dialogRef}
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
        className={styles.sheet}
      >
        <div className={styles.header}>
          <div className={styles.headerTitleGroup}>
            <h2 id={titleId} className={styles.title}>
              Room Specs Preview
            </h2>
            <p className={styles.subtitle}>{targetTitle}</p>
          </div>
          <div className={styles.headerActions}>
            {roomsWithNotes.length > 0 && (
              <>
                <button
                  type="button"
                  className={styles.button}
                  onClick={() => void handleCopyAllRooms()}
                >
                  {feedbackKey === "all" ? (
                    <Check size={14} aria-hidden="true" />
                  ) : (
                    <Copy size={14} aria-hidden="true" />
                  )}
                  Copy all
                </button>
                <span aria-live="polite" className={styles.liveStatus}>
                  {feedbackKey === "all" ? "Copied all" : ""}
                </span>
              </>
            )}
            <button
              type="button"
              className={styles.iconButton}
              aria-label="Close Room Specs Preview"
              onClick={closeSpecsPreview}
            >
              <X size={18} aria-hidden="true" />
            </button>
          </div>
        </div>

        <div className={styles.body}>
          {groups.length === 0 ? (
            <p className={styles.emptyText}>No pinned reference specs found for this item.</p>
          ) : (
            groups.map((group) => {
              const hasRoomNotes = group.specs.some((spec) => spec.kind === "note");
              const roomFeedbackKey = `room:${group.spaceId}`;

              return (
                <section
                  key={group.spaceId}
                  aria-label={group.spaceTitle}
                  className={styles.roomSection}
                >
                  <div className={styles.roomHeader}>
                    <div className={styles.roomTitleGroup}>
                      <h3 className={styles.roomTitle}>{group.spaceTitle}</h3>
                      {group.sourceHint !== null && (
                        <span className={styles.sourceHint}>{`· ${group.sourceHint}`}</span>
                      )}
                    </div>

                    <div className={styles.roomActions}>
                      {groups.length >= 2 && hasRoomNotes && (
                        <button
                          type="button"
                          className={styles.button}
                          onClick={() => void handleCopyRoomAll(group)}
                        >
                          {feedbackKey === roomFeedbackKey ? (
                            <Check size={14} aria-hidden="true" />
                          ) : (
                            <Copy size={14} aria-hidden="true" />
                          )}
                          {`Copy all (${group.spaceTitle})`}
                        </button>
                      )}
                      <button
                        type="button"
                        className={styles.linkButton}
                        onClick={() => handleOpenSpace(group.spaceId)}
                      >
                        {`Open ${group.spaceTitle}`}
                        <ArrowUpRight size={14} aria-hidden="true" />
                      </button>
                    </div>
                  </div>

                  <ul className={styles.specList}>
                    {group.specs.map((spec) => {
                      const validatedUrl =
                        spec.kind === "link" ? validateHttpUrl(spec.value) : null;
                      const isValueCopied = feedbackKey === `spec:${spec.id}`;
                      const isFullCopied = feedbackKey === `spec-full:${spec.id}`;

                      return (
                        <li key={spec.id} className={styles.specItem}>
                          <div className={styles.specTextGroup}>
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

                          <div className={styles.specActions}>
                            <button
                              type="button"
                              className={styles.button}
                              onClick={() => void handleCopyValue(spec)}
                            >
                              {isValueCopied ? (
                                <Check size={14} aria-hidden="true" />
                              ) : (
                                <Copy size={14} aria-hidden="true" />
                              )}
                              {spec.kind === "link" ? "Copy URL" : "Copy"}
                            </button>

                            {spec.kind === "note" && (
                              <button
                                type="button"
                                className={styles.button}
                                onClick={() =>
                                  void handleCopyWithRoomAndLabel(group.spaceTitle, spec)
                                }
                              >
                                {isFullCopied ? (
                                  <Check size={14} aria-hidden="true" />
                                ) : (
                                  <Copy size={14} aria-hidden="true" />
                                )}
                                Copy with room & label
                              </button>
                            )}
                          </div>
                        </li>
                      );
                    })}
                  </ul>
                </section>
              );
            })
          )}
        </div>
      </div>
    </div>
  );
}

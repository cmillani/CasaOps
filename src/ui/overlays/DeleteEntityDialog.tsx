import { AlertTriangle, X } from "lucide-react";
import type React from "react";
import { useEffect, useId, useMemo, useRef, useState } from "react";
import {
  type CasaOpsGraph,
  type CoreEntity,
  compareIds,
  compareStringsDeterministic,
  type DeleteChildrenPolicy,
  type DeleteEntityOptions,
  type DeleteFixturesPolicy,
  type DeleteImpact,
  type EntityId,
  getEntity,
  getEntityTitle,
  type Space,
  simulateDeleteImpact,
} from "../../domain";
import { ENTITY_TYPE_LABELS } from "../format/labels";
import { useCasaOpsApp } from "../state/context";
import styles from "./DeleteEntityDialog.module.css";

const FOCUSABLE_SELECTOR =
  'button:not([disabled]), [href], input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])';

function getEntityParentId(entity: CoreEntity): EntityId | null {
  if ("parent_id" in entity) {
    return entity.parent_id;
  }
  return null;
}

function getDirectSpaceUnassignedItemIds(
  graph: CasaOpsGraph,
  spaceId: EntityId,
  excludedDeletedIds: ReadonlySet<EntityId>,
): readonly EntityId[] {
  const otherSpaceCounts = new Map<EntityId, number>();
  const directIds = new Set<EntityId>();

  for (const edge of graph.edges.in_space) {
    if (edge.space_id === spaceId) {
      directIds.add(edge.entity_id);
    } else if (!excludedDeletedIds.has(edge.space_id)) {
      otherSpaceCounts.set(edge.entity_id, (otherSpaceCounts.get(edge.entity_id) ?? 0) + 1);
    }
  }

  const unassigned: EntityId[] = [];
  for (const id of directIds) {
    if (!excludedDeletedIds.has(id) && (otherSpaceCounts.get(id) ?? 0) === 0) {
      unassigned.push(id);
    }
  }
  return unassigned;
}

function pluralize(count: number, singular: string, plural: string): string {
  return `${count} ${count === 1 ? singular : plural}`;
}

export function DeleteEntityDialog(): React.JSX.Element | null {
  const {
    deleteEntityModalId,
    closeDeleteEntityModal,
    graph,
    deleteEntityWithPolicy,
    pushInspectEntity,
  } = useCasaOpsApp();

  const [selectedPolicy, setSelectedPolicy] = useState<"reparent_to_parent" | "cascade" | null>(
    null,
  );
  const [fixturesPolicy, setFixturesPolicy] = useState<DeleteFixturesPolicy>("reject");
  const [moveFixturesTo, setMoveFixturesTo] = useState<EntityId | "">("");
  const [moveItemsTo, setMoveItemsTo] = useState<EntityId | "">("");
  const [itemsTargetTouched, setItemsTargetTouched] = useState(false);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [isSubmitting, setIsSubmitting] = useState(false);

  const dialogRef = useRef<HTMLDivElement | null>(null);
  const previousFocusRef = useRef<HTMLElement | null>(null);
  const titleId = useId();
  const descId = useId();
  const radioName = useId();
  const fixturePolicySelectId = useId();
  const moveFixturesSelectId = useId();
  const moveItemsSelectId = useId();

  const lookup = deleteEntityModalId !== null ? getEntity(graph, deleteEntityModalId) : null;
  const entity = lookup?.entity ?? null;
  const entityType = lookup?.type ?? null;

  const simulation = useMemo(() => {
    if (deleteEntityModalId === null || entity === null || entityType === null) {
      return null;
    }

    const rejectResult = simulateDeleteImpact(graph, deleteEntityModalId, {
      children_policy: "reject",
    });
    if (!rejectResult.ok) {
      return {
        error: rejectResult.error.message,
        rejectImpact: null as DeleteImpact | null,
        reparentImpact: null as DeleteImpact | null,
        cascadeImpact: null as DeleteImpact | null,
      };
    }

    const rejectImpact = rejectResult.value;
    if (rejectImpact.direct_child_ids.length === 0) {
      return {
        error: null,
        rejectImpact,
        reparentImpact: null as DeleteImpact | null,
        cascadeImpact: null as DeleteImpact | null,
      };
    }

    const reparentResult = simulateDeleteImpact(graph, deleteEntityModalId, {
      children_policy: "reparent_to_parent",
    });
    const cascadeResult = simulateDeleteImpact(graph, deleteEntityModalId, {
      children_policy: "cascade",
    });

    return {
      error: null,
      rejectImpact,
      reparentImpact: reparentResult.ok ? reparentResult.value : null,
      cascadeImpact: cascadeResult.ok ? cascadeResult.value : null,
    };
  }, [deleteEntityModalId, entity, entityType, graph]);

  const hasChildren = (simulation?.rejectImpact?.direct_child_ids.length ?? 0) > 0;
  const canReparent = simulation?.reparentImpact?.allowed === true;

  // Initialize default radio selection when opening or target changes
  useEffect(() => {
    if (deleteEntityModalId === null) {
      setSelectedPolicy(null);
      setFixturesPolicy("reject");
      setMoveFixturesTo("");
      setMoveItemsTo("");
      setItemsTargetTouched(false);
      setErrorMessage(null);
      setIsSubmitting(false);
      return;
    }
    setErrorMessage(null);
    setIsSubmitting(false);
    setFixturesPolicy("reject");
    setMoveFixturesTo("");
    setMoveItemsTo("");
    setItemsTargetTouched(false);
    if (hasChildren) {
      setSelectedPolicy(canReparent ? "reparent_to_parent" : null);
    } else {
      setSelectedPolicy(null);
    }
  }, [deleteEntityModalId, hasChildren, canReparent]);

  // Auto-close stale dialog state if target entity disappears (e.g. remote tab deletion)
  useEffect(() => {
    if (deleteEntityModalId !== null && entity === null) {
      closeDeleteEntityModal();
    }
  }, [deleteEntityModalId, entity, closeDeleteEntityModal]);

  const isOpen = deleteEntityModalId !== null && entity !== null && entityType !== null;

  // Focus capture/restore on open/close
  useEffect(() => {
    if (!isOpen) {
      return;
    }
    previousFocusRef.current =
      document.activeElement instanceof HTMLElement ? document.activeElement : null;

    const focusables = dialogRef.current?.querySelectorAll<HTMLElement>(FOCUSABLE_SELECTOR);
    const first = focusables?.[0];
    if (first !== undefined) {
      first.focus();
    } else {
      dialogRef.current?.focus();
    }

    return () => {
      const target = previousFocusRef.current;
      previousFocusRef.current = null;
      if (target?.isConnected) {
        target.focus();
      }
    };
  }, [isOpen]);

  // Escape dismisses dialog
  useEffect(() => {
    if (!isOpen) {
      return;
    }
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        event.preventDefault();
        closeDeleteEntityModal();
      }
    };
    window.addEventListener("keydown", handleKeyDown);
    return () => {
      window.removeEventListener("keydown", handleKeyDown);
    };
  }, [isOpen, closeDeleteEntityModal]);

  if (!isOpen || deleteEntityModalId === null || entity === null || entityType === null) {
    return null;
  }

  const labelFor = (id: EntityId): string => getEntityTitle(graph, id) ?? id;
  const title = labelFor(deleteEntityModalId);
  const typeLabel = ENTITY_TYPE_LABELS[entityType];
  const parentId = getEntityParentId(entity);
  const grandparentLabel = parentId !== null ? labelFor(parentId) : "Top-level";

  const rejectImpact = simulation?.rejectImpact ?? null;
  const reparentImpact = simulation?.reparentImpact ?? null;
  const cascadeImpact = simulation?.cascadeImpact ?? null;

  const leafUnassignedItemIds =
    entityType === "space"
      ? getDirectSpaceUnassignedItemIds(graph, deleteEntityModalId, new Set([deleteEntityModalId]))
      : [];

  const reparentUnassignedItemIds =
    entityType === "space" && reparentImpact !== null
      ? getDirectSpaceUnassignedItemIds(
          graph,
          deleteEntityModalId,
          new Set(reparentImpact.deleted_ids),
        )
      : [];

  const handleTrapTab = (event: React.KeyboardEvent<HTMLDivElement>) => {
    if (event.key !== "Tab") {
      return;
    }
    const dialogEl = dialogRef.current;
    if (dialogEl === null) {
      return;
    }
    const focusables = Array.from(dialogEl.querySelectorAll<HTMLElement>(FOCUSABLE_SELECTOR));
    const first = focusables[0];
    const last = focusables[focusables.length - 1];
    if (first === undefined || last === undefined) {
      return;
    }
    if (event.shiftKey) {
      if (document.activeElement === first || !dialogEl.contains(document.activeElement)) {
        event.preventDefault();
        last.focus();
      }
    } else if (document.activeElement === last || !dialogEl.contains(document.activeElement)) {
      event.preventDefault();
      first.focus();
    }
  };

  const activeImpact = !hasChildren
    ? rejectImpact
    : selectedPolicy === "cascade"
      ? cascadeImpact
      : selectedPolicy === "reparent_to_parent"
        ? reparentImpact
        : rejectImpact;

  const deletedSpaceIds = new Set<EntityId>([
    deleteEntityModalId,
    ...(activeImpact !== null ? activeImpact.deleted_ids : []),
  ]);
  const availableTargetSpaces: readonly Space[] =
    entityType === "space"
      ? Object.values(graph.spaces)
          .filter((s) => !deletedSpaceIds.has(s.id))
          .sort((a, b) => {
            const cmp = compareStringsDeterministic(a.title, b.title);
            return cmp !== 0 ? cmp : compareIds(a.id, b.id);
          })
      : [];

  const affectedFixtureCount = activeImpact?.affected_fixture_ids.length ?? 0;
  const unboundRegionCount = activeImpact?.unbound_region_ids.length ?? 0;
  const clearedFloorCount = activeImpact?.cleared_floor_ids.length ?? 0;
  const effectiveMoveFixturesTo =
    fixturesPolicy === "move" && moveFixturesTo !== "" && !deletedSpaceIds.has(moveFixturesTo)
      ? moveFixturesTo
      : "";
  const effectiveMoveItemsTo =
    moveItemsTo !== "" && !deletedSpaceIds.has(moveItemsTo) ? moveItemsTo : "";

  const isSpaceBlockedByFixtures =
    entityType === "space" &&
    affectedFixtureCount > 0 &&
    (fixturesPolicy === "reject" || (fixturesPolicy === "move" && effectiveMoveFixturesTo === ""));

  const handleConfirmDelete = async () => {
    const policy: DeleteChildrenPolicy | null = hasChildren ? selectedPolicy : "reject";
    if (policy === null) {
      return;
    }
    setErrorMessage(null);
    setIsSubmitting(true);
    try {
      const hasSpaceOptions =
        entityType === "space" && (affectedFixtureCount > 0 || effectiveMoveItemsTo !== "");
      const spaceOptions: Omit<DeleteEntityOptions, "children_policy"> | undefined = hasSpaceOptions
        ? {
            ...(affectedFixtureCount > 0 ? { fixtures_policy: fixturesPolicy } : {}),
            ...(fixturesPolicy === "move" && effectiveMoveFixturesTo !== ""
              ? { move_fixtures_to: effectiveMoveFixturesTo }
              : {}),
            ...(effectiveMoveItemsTo !== "" ? { move_items_to: effectiveMoveItemsTo } : {}),
          }
        : undefined;

      const result =
        spaceOptions !== undefined
          ? await deleteEntityWithPolicy(deleteEntityModalId, policy, spaceOptions)
          : await deleteEntityWithPolicy(deleteEntityModalId, policy);
      if (result.ok) {
        closeDeleteEntityModal();
      } else {
        setErrorMessage(result.message);
      }
    } finally {
      setIsSubmitting(false);
    }
  };

  const handleOpenGrandparent = () => {
    if (parentId === null) {
      return;
    }
    closeDeleteEntityModal();
    pushInspectEntity(parentId);
  };

  const isContainmentBlocked =
    reparentImpact !== null &&
    !reparentImpact.allowed &&
    reparentImpact.blocked_reason === "CONTAINMENT_INCONSISTENCY";

  const directChildCount = rejectImpact?.direct_child_ids.length ?? 0;
  const nestedCount =
    cascadeImpact !== null
      ? Math.max(cascadeImpact.deleted_ids.length - 1, directChildCount)
      : directChildCount;

  const canSubmit =
    !isSubmitting &&
    simulation?.error === null &&
    (!hasChildren || selectedPolicy !== null) &&
    !isSpaceBlockedByFixtures;

  return (
    <div className={styles.backdrop}>
      <button
        type="button"
        tabIndex={-1}
        aria-label="Dismiss delete dialog"
        className={styles.backdropButton}
        onClick={closeDeleteEntityModal}
      />
      <div
        ref={dialogRef}
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
        aria-describedby={descId}
        tabIndex={-1}
        className={styles.dialog}
        onKeyDown={handleTrapTab}
      >
        <div className={styles.header}>
          <div className={styles.titleRow}>
            <AlertTriangle size={20} className={styles.titleIcon} aria-hidden="true" />
            <h2 id={titleId} className={styles.title}>
              {`Delete "${title}"?`}
            </h2>
          </div>
          <button
            type="button"
            className={styles.closeButton}
            aria-label="Close dialog"
            onClick={closeDeleteEntityModal}
          >
            <X size={18} aria-hidden="true" />
          </button>
        </div>

        <p id={descId} className={styles.lead}>
          {hasChildren
            ? `This ${typeLabel.toLowerCase()} has ${pluralize(directChildCount, "child item", "child items")}. Choose what should happen to them:`
            : `Review what will be removed or updated when deleting this ${typeLabel.toLowerCase()}. You can undo right afterward.`}
        </p>

        {simulation?.error !== null && simulation?.error !== undefined && (
          <p role="alert" className={styles.errorAlert}>
            {simulation.error}
          </p>
        )}

        {!hasChildren && rejectImpact !== null && (
          <div className={styles.impactSummary}>
            <ul className={styles.impactList}>
              {rejectImpact.removed_spec_count > 0 && (
                <li>
                  Deletes{" "}
                  {pluralize(rejectImpact.removed_spec_count, "pinned spec", "pinned specs")} on{" "}
                  {title}
                </li>
              )}
              {rejectImpact.removed_edge_count > 0 && (
                <li>
                  Removes {pluralize(rejectImpact.removed_edge_count, "link", "links")} connected to
                  this item
                </li>
              )}
              {rejectImpact.removed_timeline_count > 0 && (
                <li>
                  Removes{" "}
                  {pluralize(
                    rejectImpact.removed_timeline_count,
                    "timeline entry",
                    "timeline entries",
                  )}
                </li>
              )}
              {rejectImpact.removed_spec_count === 0 &&
                rejectImpact.removed_edge_count === 0 &&
                rejectImpact.removed_timeline_count === 0 && (
                  <li>No linked edges, pinned specs, or timeline entries will be removed.</li>
                )}
            </ul>

            {leafUnassignedItemIds.length > 0 && (
              <div className={styles.section}>
                <h3 className={styles.sectionHeading}>
                  Direct items becoming Unassigned / Whole House ({leafUnassignedItemIds.length})
                </h3>
                <ul className={styles.itemList}>
                  {leafUnassignedItemIds.map((id) => (
                    <li key={id}>{labelFor(id)}</li>
                  ))}
                </ul>
              </div>
            )}

            {rejectImpact.affected_dependent_ids.length > 0 && (
              <div className={styles.section}>
                <h3 className={styles.sectionHeading}>
                  Items losing this prerequisite ({rejectImpact.affected_dependent_ids.length})
                </h3>
                <ul className={styles.itemList}>
                  {rejectImpact.affected_dependent_ids.map((id) => (
                    <li key={id}>{labelFor(id)}</li>
                  ))}
                </ul>
              </div>
            )}
          </div>
        )}

        {hasChildren && (
          <fieldset className={styles.policyGroup}>
            <legend className={styles.policyLegend}>How to handle child items</legend>

            <div
              className={`${styles.radioCard} ${
                selectedPolicy === "reparent_to_parent" ? styles.radioCardSelected : ""
              } ${!canReparent ? styles.radioCardDisabled : ""}`}
            >
              <label className={styles.radioLabel}>
                <input
                  type="radio"
                  name={radioName}
                  value="reparent_to_parent"
                  className={styles.radioInput}
                  disabled={!canReparent || isSubmitting}
                  checked={selectedPolicy === "reparent_to_parent"}
                  onChange={() => setSelectedPolicy("reparent_to_parent")}
                />
                <span>
                  Move {pluralize(directChildCount, "child item", "child items")} up to{" "}
                  {grandparentLabel}
                </span>
              </label>

              {entityType === "space" && reparentImpact !== null && (
                <p className={styles.optionNote}>
                  Sub-rooms are kept, but {title}&apos;s own{" "}
                  {pluralize(reparentImpact.removed_spec_count, "pinned spec", "pinned specs")} will
                  be deleted and{" "}
                  {pluralize(reparentUnassignedItemIds.length, "direct item", "direct items")} will
                  become Unassigned / Whole House.
                </p>
              )}

              {entityType !== "space" && reparentImpact !== null && reparentImpact.allowed && (
                <p className={styles.optionNote}>
                  Keeps child items intact under {grandparentLabel} while removing{" "}
                  {pluralize(reparentImpact.removed_edge_count, "link", "links")} on {title}.
                </p>
              )}

              {isContainmentBlocked && (
                <div className={styles.warningBox} role="note">
                  <p className={styles.warningText}>
                    Cannot move open child items up to &ldquo;{grandparentLabel}&rdquo; because{" "}
                    &ldquo;{grandparentLabel}&rdquo; is already finished or unlocked. Reopen it
                    first, or delete the nested items together.
                  </p>
                  {parentId !== null && (
                    <button
                      type="button"
                      className={styles.recoveryButton}
                      onClick={handleOpenGrandparent}
                    >
                      Open {grandparentLabel}
                    </button>
                  )}
                </div>
              )}
            </div>

            <div
              className={`${styles.radioCard} ${
                selectedPolicy === "cascade" ? styles.radioCardSelected : ""
              }`}
            >
              <label className={styles.radioLabel}>
                <input
                  type="radio"
                  name={radioName}
                  value="cascade"
                  className={styles.radioInput}
                  disabled={isSubmitting || cascadeImpact === null}
                  checked={selectedPolicy === "cascade"}
                  onChange={() => setSelectedPolicy("cascade")}
                />
                <span>
                  Delete this item and all{" "}
                  {pluralize(nestedCount, "nested child item", "nested child items")}
                </span>
              </label>

              {cascadeImpact !== null && (
                <p className={styles.optionNote}>
                  Deletes {pluralize(cascadeImpact.deleted_ids.length, "total item", "total items")}
                  , removes {pluralize(cascadeImpact.removed_edge_count, "link", "links")}
                  {cascadeImpact.removed_spec_count > 0
                    ? `, and deletes ${pluralize(cascadeImpact.removed_spec_count, "pinned spec", "pinned specs")}`
                    : ""}
                  .
                </p>
              )}

              {cascadeImpact !== null && cascadeImpact.affected_dependent_ids.length > 0 && (
                <div className={styles.section}>
                  <h3 className={styles.sectionHeading}>
                    Items losing prerequisites ({cascadeImpact.affected_dependent_ids.length})
                  </h3>
                  <ul className={styles.itemList}>
                    {cascadeImpact.affected_dependent_ids.map((id) => (
                      <li key={id}>{labelFor(id)}</li>
                    ))}
                  </ul>
                </div>
              )}
            </div>
          </fieldset>
        )}

        {entityType === "space" &&
          (affectedFixtureCount > 0 ||
            leafUnassignedItemIds.length > 0 ||
            unboundRegionCount > 0 ||
            clearedFloorCount > 0) && (
            <div className={styles.spaceOptionsSection} data-testid="space-delete-options">
              <p className={styles.spaceSummaryLine}>
                {[
                  leafUnassignedItemIds.length > 0
                    ? effectiveMoveItemsTo !== ""
                      ? `${pluralize(leafUnassignedItemIds.length, "item", "items")} will move to ${labelFor(effectiveMoveItemsTo)}`
                      : `${pluralize(leafUnassignedItemIds.length, "item", "items")} will lose this room`
                    : null,
                  affectedFixtureCount > 0
                    ? fixturesPolicy === "move" && effectiveMoveFixturesTo !== ""
                      ? `${pluralize(affectedFixtureCount, "fixture", "fixtures")} will move to ${labelFor(effectiveMoveFixturesTo)}`
                      : fixturesPolicy === "delete"
                        ? `${pluralize(affectedFixtureCount, "fixture", "fixtures")} will be deleted`
                        : `${pluralize(affectedFixtureCount, "fixture", "fixtures")} require an action`
                    : null,
                  unboundRegionCount > 0
                    ? `${pluralize(unboundRegionCount, "map region", "map regions")} will be unbound`
                    : null,
                  clearedFloorCount > 0
                    ? `${pluralize(clearedFloorCount, "floor plan", "floor plans")} will clear umbrella space`
                    : null,
                ]
                  .filter((part): part is string => part !== null)
                  .join(" · ")}
              </p>

              {affectedFixtureCount > 0 && (
                <>
                  <div className={styles.fieldRow}>
                    <label htmlFor={fixturePolicySelectId} className={styles.fieldLabel}>
                      Fixtures in this space ({affectedFixtureCount})
                    </label>
                    <select
                      id={fixturePolicySelectId}
                      className={styles.selectInput}
                      value={fixturesPolicy}
                      onChange={(event) => {
                        const next = event.target.value as DeleteFixturesPolicy;
                        setFixturesPolicy(next);
                        if (
                          next === "move" &&
                          moveFixturesTo === "" &&
                          availableTargetSpaces[0] !== undefined
                        ) {
                          const defaultTarget = availableTargetSpaces[0].id;
                          setMoveFixturesTo(defaultTarget);
                          if (!itemsTargetTouched) {
                            setMoveItemsTo(defaultTarget);
                          }
                        }
                      }}
                    >
                      <option value="reject">Choose an action for fixtures…</option>
                      {availableTargetSpaces.length > 0 && (
                        <option value="move">Move fixtures to another room</option>
                      )}
                      <option value="delete">Delete fixtures (removes their TARGETS links)</option>
                    </select>
                  </div>

                  {fixturesPolicy === "move" && availableTargetSpaces.length > 0 && (
                    <div className={styles.fieldRow}>
                      <label htmlFor={moveFixturesSelectId} className={styles.fieldLabel}>
                        Move fixtures to
                      </label>
                      <select
                        id={moveFixturesSelectId}
                        className={styles.selectInput}
                        value={effectiveMoveFixturesTo}
                        onChange={(event) => {
                          const target = event.target.value;
                          setMoveFixturesTo(target);
                          // Spec §2.1: default item target to fixture target when selected
                          if (!itemsTargetTouched) {
                            setMoveItemsTo(target);
                          }
                        }}
                      >
                        <option value="">Select destination space…</option>
                        {availableTargetSpaces.map((sp) => (
                          <option key={sp.id} value={sp.id}>
                            {sp.title}
                          </option>
                        ))}
                      </select>
                    </div>
                  )}
                </>
              )}

              {availableTargetSpaces.length > 0 && (
                <div className={styles.fieldRow}>
                  <label htmlFor={moveItemsSelectId} className={styles.fieldLabel}>
                    Linked items in this space
                  </label>
                  <select
                    id={moveItemsSelectId}
                    className={styles.selectInput}
                    value={effectiveMoveItemsTo}
                    onChange={(event) => {
                      setItemsTargetTouched(true);
                      setMoveItemsTo(event.target.value);
                    }}
                  >
                    <option value="">Remove room link (keep items unassigned)</option>
                    {availableTargetSpaces.map((sp) => (
                      <option key={sp.id} value={sp.id}>
                        Move items to {sp.title}
                      </option>
                    ))}
                  </select>
                </div>
              )}
            </div>
          )}

        {entityType === "fixture" && unboundRegionCount > 0 && (
          <div className={styles.spaceOptionsSection}>
            <p className={styles.spaceSummaryLine}>
              Unbinds {pluralize(unboundRegionCount, "component region", "component regions")} on
              the floor plan (shape kept as unbound).
            </p>
          </div>
        )}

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
            onClick={closeDeleteEntityModal}
          >
            Keep Item
          </button>
          <button
            type="button"
            className={styles.dangerButton}
            disabled={!canSubmit}
            onClick={() => {
              void handleConfirmDelete();
            }}
          >
            {hasChildren ? "Delete" : `Delete ${typeLabel}`}
          </button>
        </div>
      </div>
    </div>
  );
}

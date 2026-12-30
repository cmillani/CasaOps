import { useCallback } from "react";
import {
  type AnyNodeStatus,
  addDependency,
  addTimelineNote,
  type CasaOpsGraph,
  type DomainError,
  dismissCancellationReview,
  type EntityId,
  err,
  flipBallInCourt,
  type GateBallInCourt,
  getEntityTitle,
  getEntityType,
  type IsoDate,
  ok,
  type Result,
  removeFulfills,
  simulateCancellationImpact,
  simulateDeferralImpact,
  transitionStatus,
  updateGate,
  updateTask,
} from "../../domain";
import { BALL_IN_COURT_LABELS } from "../format/labels";
import {
  buildTransitionPromotions,
  type CasaOpsProviderRuntime,
  deriveSafeGraphState,
  formatDomainError,
} from "./appProviderRuntime";
import type { AtomicCommitFeedback, AtomicCommitResult } from "./context";

export function useWorkflowActions(
  runtime: CasaOpsProviderRuntime,
  commitAtomicGraphChange: <TOutput extends { readonly graph: CasaOpsGraph }>(
    mutate: (
      graph: CasaOpsGraph,
      ctx: import("../../domain").MutationContext,
      currentToday: IsoDate,
    ) => Result<TOutput, DomainError>,
    buildFeedback: (output: TOutput, previousGraph: CasaOpsGraph) => AtomicCommitFeedback,
  ) => Promise<AtomicCommitResult<TOutput>>,
) {
  const {
    router,
    effectiveGraphRef,
    todayRef,
    refinementRef,
    undoSnapshotRef,
    restoredTimelineSeqRef,
    restoredRefinementNoteSeqRef,
    setErrorNotice,
    setRestoredTimelineDraft,
    setRestoredRefinementNote,
    setPendingDialog,
    commitGraphMutation,
  } = runtime;

  const completeOrUnlock = useCallback(
    async (
      entityId: EntityId,
      options?: { readonly skipEmptyDeliverableConfirm?: boolean },
    ): Promise<boolean> => {
      const currentGraph = effectiveGraphRef.current;
      const entityType = getEntityType(currentGraph, entityId);
      if (entityType !== "task" && entityType !== "deliverable" && entityType !== "gate") {
        return false;
      }

      if (entityType === "deliverable" && options?.skipEmptyDeliverableConfirm !== true) {
        const currentDerived = deriveSafeGraphState(currentGraph, todayRef.current);
        const needsStep = currentDerived.queues.needs_next_action.some(
          (entry) => entry.entity_id === entityId && entry.reason === "no_delivery_step_yet",
        );
        if (needsStep) {
          setPendingDialog({ kind: "empty_deliverable_done", entityId });
          return false;
        }
      }

      setPendingDialog((prev) =>
        prev?.kind === "empty_deliverable_done" && prev.entityId === entityId ? null : prev,
      );

      const title = getEntityTitle(currentGraph, entityId) ?? entityId;
      const nextStatus: AnyNodeStatus = entityType === "gate" ? "unlocked" : "done";
      const baseSummary = entityType === "gate" ? `Unlocked ${title}` : `Completed ${title}`;
      const undoLabel = entityType === "gate" ? `Unlock ${title}` : `Complete ${title}`;

      const result = await commitGraphMutation(
        (g, ctx, currentToday) => transitionStatus(g, entityId, nextStatus, ctx, currentToday),
        (output) => {
          const { summary, promotions } = buildTransitionPromotions(output, entityId, baseSummary);
          return {
            undoLabel,
            refinement: {
              summary,
              targetEntityId: entityId,
              targetEntityType: entityType,
              showDatePresets: false,
              showNoteAction: false,
              promotions,
            },
          };
        },
      );
      return result.ok;
    },
    [commitGraphMutation],
  );

  const setTaskOrDeliverableInProgress = useCallback(
    async (entityId: EntityId, inProgress: boolean): Promise<boolean> => {
      const currentGraph = effectiveGraphRef.current;
      const entityType = getEntityType(currentGraph, entityId);
      if (entityType !== "task" && entityType !== "deliverable") {
        return false;
      }
      const title = getEntityTitle(currentGraph, entityId) ?? entityId;
      const nextStatus: AnyNodeStatus = inProgress
        ? "in_progress"
        : entityType === "task"
          ? "todo"
          : "planned";
      const summary = inProgress
        ? `Started "${title}"`
        : entityType === "task"
          ? `Moved "${title}" back to To Do`
          : `Moved "${title}" back to Planned`;
      const undoLabel = inProgress
        ? `Start ${title}`
        : `Move ${title} back to ${entityType === "task" ? "To Do" : "Planned"}`;

      const result = await commitGraphMutation(
        (g, ctx, currentToday) => transitionStatus(g, entityId, nextStatus, ctx, currentToday),
        () => ({
          undoLabel,
          refinement: {
            summary,
            targetEntityId: entityId,
            targetEntityType: entityType,
            showDatePresets: false,
            showNoteAction: false,
            promotions: [],
          },
        }),
      );
      return result.ok;
    },
    [commitGraphMutation],
  );

  const reopenEntity = useCallback(
    async (entityId: EntityId): Promise<boolean> => {
      const currentGraph = effectiveGraphRef.current;
      const entityType = getEntityType(currentGraph, entityId);
      if (entityType !== "task" && entityType !== "deliverable" && entityType !== "gate") {
        return false;
      }

      const title = getEntityTitle(currentGraph, entityId) ?? entityId;
      const nextStatus: AnyNodeStatus =
        entityType === "gate" ? "locked" : entityType === "deliverable" ? "planned" : "todo";

      const result = await commitGraphMutation(
        (g, ctx, currentToday) => transitionStatus(g, entityId, nextStatus, ctx, currentToday),
        (output) => {
          const autoTitles = output.auto_reopened_ids.map(
            (id) => getEntityTitle(output.graph, id) ?? id,
          );
          const summary =
            autoTitles.length > 0
              ? `Reopened ${title} (also reopened ${autoTitles.join(", ")})`
              : `Reopened ${title}`;
          return {
            undoLabel: `Reopen ${title}`,
            refinement: {
              summary,
              targetEntityId: entityId,
              targetEntityType: entityType,
              showDatePresets: false,
              showNoteAction: false,
              promotions: [],
            },
          };
        },
      );
      return result.ok;
    },
    [commitGraphMutation],
  );

  const handOffEntity = useCallback(
    async (entityId: EntityId): Promise<boolean> => {
      const currentGraph = effectiveGraphRef.current;
      const entityType = getEntityType(currentGraph, entityId);
      if (entityType !== "task" && entityType !== "gate") {
        return false;
      }
      const title = getEntityTitle(currentGraph, entityId) ?? entityId;

      const result = await commitGraphMutation(
        (g, ctx) => flipBallInCourt(g, entityId, "external", ctx),
        () => ({
          undoLabel: `Hand off ${title}`,
          refinement: {
            summary: `Handed off ${title}`,
            targetEntityId: entityId,
            targetEntityType: entityType,
            showDatePresets: true,
            showNoteAction: true,
            noteActionLabel: `+ Note on "${title}"`,
            canUndoNote: false,
            flipUndoLabel: "Undo Flip",
            promotions: [],
          },
        }),
      );
      return result.ok;
    },
    [commitGraphMutation],
  );

  const takeTurnEntity = useCallback(
    async (entityId: EntityId): Promise<boolean> => {
      const currentGraph = effectiveGraphRef.current;
      const entityType = getEntityType(currentGraph, entityId);
      if (entityType !== "task" && entityType !== "gate") {
        return false;
      }
      const title = getEntityTitle(currentGraph, entityId) ?? entityId;

      const result = await commitGraphMutation(
        (g, ctx) => {
          if (entityType === "gate") {
            const gate = g.gates[entityId];
            if (gate !== undefined && gate.ball_in_court === "none") {
              return flipBallInCourt(g, entityId, "me", ctx, {
                follow_up_date: gate.follow_up_date,
              });
            }
          }
          return flipBallInCourt(g, entityId, "me", ctx);
        },
        (output, previousGraph) => {
          const prevFollowUpDate =
            entityType === "gate"
              ? (previousGraph.gates[entityId]?.follow_up_date ?? null)
              : (previousGraph.tasks[entityId]?.follow_up_date ?? null);
          const nextFollowUpDate =
            entityType === "gate"
              ? (output.graph.gates[entityId]?.follow_up_date ?? null)
              : (output.graph.tasks[entityId]?.follow_up_date ?? null);
          const followUpCleared = prevFollowUpDate !== null && nextFollowUpDate === null;

          return {
            undoLabel: `Move ${title} to My Turn`,
            refinement: {
              summary: followUpCleared
                ? `Moved "${title}" to My Turn (check-in cleared)`
                : `Moved "${title}" to My Turn`,
              targetEntityId: entityId,
              targetEntityType: entityType,
              showDatePresets: false,
              showNoteAction: true,
              noteActionLabel: `+ Note on "${title}"`,
              canUndoNote: false,
              flipUndoLabel: "Undo Flip",
              promotions: [],
            },
          };
        },
      );
      return result.ok;
    },
    [commitGraphMutation],
  );

  const updateCheckInDates = useCallback(
    async (
      targets: readonly { readonly id: EntityId; readonly entityType: "task" | "gate" }[],
      followUpDate: IsoDate | null,
      options?: { readonly preserveRefinementChain?: boolean },
    ): Promise<boolean> => {
      const seen = new Set<EntityId>();
      const uniqueTargets = targets.filter((target) => {
        if (seen.has(target.id)) {
          return false;
        }
        seen.add(target.id);
        return true;
      });
      if (uniqueTargets.length === 0) {
        return false;
      }

      const preserveChain = options?.preserveRefinementChain === true;

      const result = await commitGraphMutation(
        (g, ctx) => {
          let nextGraph = g;
          for (const target of uniqueTargets) {
            const updated =
              target.entityType === "task"
                ? updateTask(nextGraph, target.id, { follow_up_date: followUpDate }, ctx)
                : updateGate(nextGraph, target.id, { follow_up_date: followUpDate }, ctx);
            if (!updated.ok) {
              return updated;
            }
            nextGraph = updated.value.graph;
          }
          return ok({ graph: nextGraph });
        },
        (output) => {
          const firstTarget = uniqueTargets[0];
          const firstTitle =
            firstTarget !== undefined
              ? (getEntityTitle(output.graph, firstTarget.id) ?? firstTarget.id)
              : "";
          const summary =
            uniqueTargets.length === 1
              ? followUpDate !== null
                ? `Check-in set to ${followUpDate} · ${firstTitle}`
                : `Cleared check-in · ${firstTitle}`
              : followUpDate !== null
                ? `Updated check-in to ${followUpDate} for ${uniqueTargets.length} items`
                : `Cleared check-in for ${uniqueTargets.length} items`;

          const activeRefinement = refinementRef.current;
          if (preserveChain && activeRefinement !== null) {
            return {
              undoLabel: undoSnapshotRef.current?.label ?? "Update check-in",
              preserveRefinementChain: true,
              clearNoteUndoSlot: true,
              refinement: {
                summary,
                targetEntityId: activeRefinement.targetEntityId,
                targetEntityType: activeRefinement.targetEntityType,
                showDatePresets: activeRefinement.showDatePresets,
                showNoteAction: activeRefinement.showNoteAction,
                ...(activeRefinement.noteActionLabel !== undefined
                  ? { noteActionLabel: activeRefinement.noteActionLabel }
                  : {}),
                canUndoNote: false,
                ...(activeRefinement.flipUndoLabel !== undefined
                  ? { flipUndoLabel: activeRefinement.flipUndoLabel }
                  : {}),
                promotions: activeRefinement.promotions,
              },
            };
          }

          return {
            undoLabel:
              uniqueTargets.length === 1 ? `Update check-in for ${firstTitle}` : "Update check-in",
            refinement: {
              summary,
              targetEntityId: uniqueTargets.length === 1 ? (firstTarget?.id ?? null) : null,
              targetEntityType:
                uniqueTargets.length === 1 ? (firstTarget?.entityType ?? null) : null,
              showDatePresets: false,
              showNoteAction: false,
              promotions: [],
            },
          };
        },
      );
      return result.ok;
    },
    [commitGraphMutation],
  );

  const addNoteToEntity = useCallback(
    async (
      entityId: EntityId,
      text: string,
      options?: { readonly source?: "timeline" | "refinement_bar" },
    ): Promise<boolean> => {
      const trimmed = text.trim();
      if (trimmed.length === 0) {
        return false;
      }

      const currentGraph = effectiveGraphRef.current;
      const title = getEntityTitle(currentGraph, entityId) ?? entityId;
      const source = options?.source;
      const activeRefinement = refinementRef.current;
      const isRefinementBarChain =
        (source === "refinement_bar" && undoSnapshotRef.current !== null) ||
        (source === undefined &&
          activeRefinement !== null &&
          activeRefinement.targetEntityId === entityId &&
          undoSnapshotRef.current !== null);

      const result = await commitGraphMutation(
        (g, ctx) => addTimelineNote(g, entityId, trimmed, ctx),
        (_output, previousGraph) => {
          if (isRefinementBarChain) {
            return {
              undoLabel: undoSnapshotRef.current?.label ?? `Add note to ${title}`,
              preserveRefinementChain: true,
              noteUndoSlot: {
                preNoteGraph: previousGraph,
                undoneNoteText: trimmed,
              },
              refinement: {
                summary: `Note added to "${title}"`,
                targetEntityId: activeRefinement?.targetEntityId ?? entityId,
                targetEntityType: activeRefinement?.targetEntityType ?? null,
                showDatePresets: activeRefinement?.showDatePresets ?? false,
                showNoteAction: false,
                noteActionLabel: activeRefinement?.noteActionLabel ?? `+ Note on "${title}"`,
                canUndoNote: true,
                flipUndoLabel: activeRefinement?.flipUndoLabel ?? null,
                promotions: activeRefinement?.promotions ?? [],
              },
            };
          }

          return {
            undoLabel: `Add note to ${title}`,
            ...(source === "timeline"
              ? { restoredTimelineDraftOnUndo: { entityId, text: trimmed } }
              : {}),
            refinement: {
              summary: `Note added to "${title}"`,
              targetEntityId: entityId,
              targetEntityType: null,
              showDatePresets: false,
              showNoteAction: false,
              canUndoNote: false,
              flipUndoLabel: null,
              promotions: [],
            },
          };
        },
      );
      return result.ok;
    },
    [commitGraphMutation],
  );

  const undoRefinementNote = useCallback(async (): Promise<boolean> => {
    const snapshot = undoSnapshotRef.current;
    if (snapshot === null || snapshot.preNoteGraph === undefined) {
      return false;
    }

    const preNoteGraph = snapshot.preNoteGraph;
    const restoredText = snapshot.undoneNoteText ?? "";
    const activeRefinement = refinementRef.current;

    const result = await commitGraphMutation(
      () => ok({ graph: preNoteGraph }),
      () => ({
        undoLabel: snapshot.label,
        preserveRefinementChain: true,
        clearNoteUndoSlot: true,
        refinement: {
          summary: "Note undone",
          targetEntityId: activeRefinement?.targetEntityId ?? null,
          targetEntityType: activeRefinement?.targetEntityType ?? null,
          showDatePresets: activeRefinement?.showDatePresets ?? false,
          showNoteAction: true,
          noteActionLabel: activeRefinement?.noteActionLabel ?? null,
          canUndoNote: false,
          flipUndoLabel: activeRefinement?.flipUndoLabel ?? null,
          promotions: activeRefinement?.promotions ?? [],
        },
      }),
    );

    if (result.ok) {
      restoredRefinementNoteSeqRef.current += 1;
      setRestoredRefinementNote({
        text: restoredText,
        seq: restoredRefinementNoteSeqRef.current,
      });
    }
    return result.ok;
  }, [commitGraphMutation]);

  const dismissCancellationReviewItem = useCallback(
    async (entityId: EntityId, canceledPrereqId: EntityId): Promise<boolean> => {
      const currentGraph = effectiveGraphRef.current;
      const matchingReviews = currentGraph.cancellation_reviews.filter(
        (review) =>
          review.dependent_id === entityId &&
          review.canceled_prerequisite_id === canceledPrereqId &&
          review.dismissed_at === null,
      );
      if (matchingReviews.length === 0) {
        return false;
      }

      const result = await commitGraphMutation(
        (g, ctx) => {
          let nextGraph = g;
          for (const review of matchingReviews) {
            const dismissed = dismissCancellationReview(nextGraph, review.id, ctx);
            if (!dismissed.ok) {
              return dismissed;
            }
            nextGraph = dismissed.value.graph;
          }
          return ok({ graph: nextGraph });
        },
        () => ({
          undoLabel: "Dismiss review",
          refinement: {
            summary: "Review dismissed",
            targetEntityId: entityId,
            targetEntityType: null,
            showDatePresets: false,
            showNoteAction: false,
            promotions: [],
          },
        }),
      );
      return result.ok;
    },
    [commitGraphMutation],
  );

  const dismissAllCancellationReviews = useCallback(
    async (entityId: EntityId): Promise<boolean> => {
      const currentGraph = effectiveGraphRef.current;
      const activeReviews = currentGraph.cancellation_reviews.filter(
        (review) => review.dependent_id === entityId && review.dismissed_at === null,
      );
      if (activeReviews.length === 0) {
        return false;
      }

      const result = await commitGraphMutation(
        (g, ctx) => {
          let nextGraph = g;
          for (const review of activeReviews) {
            const dismissed = dismissCancellationReview(nextGraph, review.id, ctx);
            if (!dismissed.ok) {
              return dismissed;
            }
            nextGraph = dismissed.value.graph;
          }
          return ok({ graph: nextGraph });
        },
        () => ({
          undoLabel: "Dismiss reviews",
          refinement: {
            summary:
              activeReviews.length === 1
                ? "Review dismissed"
                : `Dismissed ${activeReviews.length} reviews`,
            targetEntityId: entityId,
            targetEntityType: null,
            showDatePresets: false,
            showNoteAction: false,
            promotions: [],
          },
        }),
      );
      return result.ok;
    },
    [commitGraphMutation],
  );

  const resumeDeferredTargets = useCallback(
    async (targetIds: readonly EntityId[]): Promise<boolean> => {
      const uniqueIds = Array.from(new Set(targetIds));
      if (uniqueIds.length === 0) {
        return false;
      }

      const result = await commitGraphMutation(
        (g, ctx, currentToday) => {
          let nextGraph = g;
          for (const id of uniqueIds) {
            const entityType = getEntityType(nextGraph, id);
            if (entityType !== "task" && entityType !== "deliverable") {
              return err({
                code: "INVALID_STATUS_TRANSITION",
                message: `Cannot resume entity "${id}": only deferred tasks and deliverables can be resumed.`,
              });
            }
            const targetStatus: AnyNodeStatus = entityType === "task" ? "todo" : "planned";
            const transitioned = transitionStatus(nextGraph, id, targetStatus, ctx, currentToday);
            if (!transitioned.ok) {
              return transitioned;
            }
            nextGraph = transitioned.value.graph;
          }
          return ok({ graph: nextGraph });
        },
        (output) => {
          const firstId = uniqueIds[0];
          const firstTitle =
            firstId !== undefined ? (getEntityTitle(output.graph, firstId) ?? firstId) : "";
          const summary =
            uniqueIds.length === 1
              ? `Resumed ${firstTitle}`
              : `Resumed ${uniqueIds.length} deferred items`;
          return {
            undoLabel:
              uniqueIds.length === 1 ? `Resume ${firstTitle}` : `Resume ${uniqueIds.length} items`,
            refinement: {
              summary,
              targetEntityId: uniqueIds.length === 1 ? (firstId ?? null) : null,
              targetEntityType: null,
              showDatePresets: false,
              showNoteAction: false,
              promotions: [],
            },
          };
        },
      );
      return result.ok;
    },
    [commitGraphMutation],
  );

  const confirmDeferEntity = useCallback(
    async (entityId: EntityId): Promise<boolean> => {
      setPendingDialog((prev) =>
        prev?.kind === "defer" && prev.entityId === entityId ? null : prev,
      );
      const currentGraph = effectiveGraphRef.current;
      const title = getEntityTitle(currentGraph, entityId) ?? entityId;
      const task = currentGraph.tasks[entityId];
      const hasCalendarDates =
        task !== undefined && (task.scheduled_date !== null || task.follow_up_date !== null);

      const result = await commitGraphMutation(
        (g, ctx, currentToday) => transitionStatus(g, entityId, "deferred", ctx, currentToday),
        () => ({
          undoLabel: `Defer ${title}`,
          refinement: {
            summary: hasCalendarDates
              ? `${title} — Deferred — hidden from Calendar and reminders until resumed.`
              : `Deferred ${title}`,
            targetEntityId: entityId,
            targetEntityType: null,
            showDatePresets: false,
            showNoteAction: false,
            promotions: [],
          },
        }),
      );
      return result.ok;
    },
    [commitGraphMutation],
  );

  const requestDeferEntity = useCallback(
    async (entityId: EntityId): Promise<boolean> => {
      const impactRes = simulateDeferralImpact(
        effectiveGraphRef.current,
        entityId,
        todayRef.current,
      );
      if (!impactRes.ok) {
        setErrorNotice(formatDomainError(impactRes.error));
        return false;
      }
      if (!impactRes.value.has_active_impact) {
        return confirmDeferEntity(entityId);
      }
      setPendingDialog({ kind: "defer", entityId, impact: impactRes.value });
      return false;
    },
    [confirmDeferEntity],
  );

  const confirmCancelEntity = useCallback(
    async (entityId: EntityId): Promise<boolean> => {
      setPendingDialog((prev) =>
        prev?.kind === "cancel" && prev.entityId === entityId ? null : prev,
      );
      const currentGraph = effectiveGraphRef.current;
      const title = getEntityTitle(currentGraph, entityId) ?? entityId;

      const result = await commitGraphMutation(
        (g, ctx, currentToday) => transitionStatus(g, entityId, "canceled", ctx, currentToday),
        (output) => {
          const { summary, promotions } = buildTransitionPromotions(
            output,
            entityId,
            `Canceled ${title}`,
          );
          return {
            undoLabel: `Cancel ${title}`,
            refinement: {
              summary,
              targetEntityId: entityId,
              targetEntityType: null,
              showDatePresets: false,
              showNoteAction: false,
              promotions,
            },
          };
        },
      );
      return result.ok;
    },
    [commitGraphMutation],
  );

  const requestCancelEntity = useCallback(
    async (entityId: EntityId): Promise<boolean> => {
      const impactRes = simulateCancellationImpact(
        effectiveGraphRef.current,
        entityId,
        todayRef.current,
      );
      if (!impactRes.ok) {
        setErrorNotice(formatDomainError(impactRes.error));
        return false;
      }
      const totalDirectDependents =
        impactRes.value.direct_dependents_becoming_unblocked_ids.length +
        impactRes.value.direct_dependents_remaining_blocked_ids.length +
        impactRes.value.deferred_direct_dependent_ids.length;
      if (totalDirectDependents === 0) {
        return confirmCancelEntity(entityId);
      }
      setPendingDialog({ kind: "cancel", entityId, impact: impactRes.value });
      return false;
    },
    [confirmCancelEntity],
  );

  const setEntityBallInCourt = useCallback(
    async (
      entityId: EntityId,
      owner: GateBallInCourt,
      options?: {
        readonly preserveFollowUpDate?: boolean;
        readonly preserveRefinementChain?: boolean;
      },
    ): Promise<boolean> => {
      const currentGraph = effectiveGraphRef.current;
      const entityType = getEntityType(currentGraph, entityId);
      if (entityType !== "task" && entityType !== "gate") {
        return false;
      }
      const title = getEntityTitle(currentGraph, entityId) ?? entityId;
      const ownerLabel = BALL_IN_COURT_LABELS[owner];
      const preserveChain = options?.preserveRefinementChain === true;

      const result = await commitGraphMutation(
        (g, ctx) => {
          const currentFollowUpDate =
            entityType === "gate"
              ? (g.gates[entityId]?.follow_up_date ?? null)
              : (g.tasks[entityId]?.follow_up_date ?? null);
          const prevOwner =
            entityType === "gate"
              ? (g.gates[entityId]?.ball_in_court ?? null)
              : (g.tasks[entityId]?.ball_in_court ?? null);
          const isGateMeNone =
            entityType === "gate" &&
            ((prevOwner === "me" && owner === "none") || (prevOwner === "none" && owner === "me"));

          if (isGateMeNone || options?.preserveFollowUpDate === true) {
            return flipBallInCourt(g, entityId, owner, ctx, {
              follow_up_date: currentFollowUpDate,
            });
          }
          return flipBallInCourt(g, entityId, owner, ctx);
        },
        (output, previousGraph) => {
          const prevFollowUpDate =
            entityType === "gate"
              ? (previousGraph.gates[entityId]?.follow_up_date ?? null)
              : (previousGraph.tasks[entityId]?.follow_up_date ?? null);
          const nextFollowUpDate =
            entityType === "gate"
              ? (output.graph.gates[entityId]?.follow_up_date ?? null)
              : (output.graph.tasks[entityId]?.follow_up_date ?? null);
          const followUpCleared = prevFollowUpDate !== null && nextFollowUpDate === null;
          const summary = followUpCleared
            ? `Moved "${title}" to ${ownerLabel} (check-in cleared)`
            : `Moved "${title}" to ${ownerLabel}`;

          return {
            undoLabel:
              preserveChain && undoSnapshotRef.current !== null
                ? undoSnapshotRef.current.label
                : `Set ${title} to ${ownerLabel}`,
            ...(preserveChain ? { preserveRefinementChain: true, clearNoteUndoSlot: true } : {}),
            refinement: {
              summary,
              targetEntityId: entityId,
              targetEntityType: entityType,
              showDatePresets: owner === "external",
              showNoteAction: true,
              noteActionLabel: `+ Note on "${title}"`,
              canUndoNote: false,
              flipUndoLabel: "Undo Flip",
              promotions: [],
            },
          };
        },
      );
      return result.ok;
    },
    [commitGraphMutation],
  );

  const updateGateUnlockDate = useCallback(
    async (gateId: EntityId, unlockDate: IsoDate | null): Promise<boolean> => {
      const currentGraph = effectiveGraphRef.current;
      const gate = currentGraph.gates[gateId];
      if (gate === undefined) {
        return false;
      }
      const title = gate.title;

      const result = await commitGraphMutation(
        (g, ctx) => updateGate(g, gateId, { unlock_date: unlockDate }, ctx),
        (output) => {
          const updatedGate = output.graph.gates[gateId];
          const currentTurn = updatedGate?.ball_in_court ?? gate.ball_in_court;
          const currentToday = todayRef.current;

          if (unlockDate !== null && unlockDate > currentToday && currentTurn !== "none") {
            return {
              undoLabel: `Update unlock date for ${title}`,
              refinement: {
                summary: `Updated unlock date for "${title}"`,
                targetEntityId: gateId,
                targetEntityType: "gate",
                showDatePresets: false,
                showNoteAction: false,
                promotions: [
                  {
                    kind: "set_gate_turn",
                    entityId: gateId,
                    gateTurn: "none",
                    label: "Switch to Passive / Date-Driven",
                  },
                ],
              },
            };
          }

          if (unlockDate === null && currentTurn === "none") {
            return {
              undoLabel: `Update unlock date for ${title}`,
              refinement: {
                summary: "Unlock date cleared — gate is now in Passive Watch",
                targetEntityId: gateId,
                targetEntityType: "gate",
                showDatePresets: false,
                showNoteAction: false,
                promotions: [
                  {
                    kind: "set_gate_turn",
                    entityId: gateId,
                    gateTurn: "me",
                    label: "Switch to My Turn",
                  },
                ],
              },
            };
          }

          return {
            undoLabel: `Update unlock date for ${title}`,
            refinement: {
              summary:
                unlockDate !== null
                  ? `Updated unlock date for "${title}"`
                  : `Cleared unlock date for "${title}"`,
              targetEntityId: gateId,
              targetEntityType: "gate",
              showDatePresets: false,
              showNoteAction: false,
              promotions: [],
            },
          };
        },
      );
      return result.ok;
    },
    [commitGraphMutation],
  );

  const switchDiscoveryFulfillsToPrerequisite = useCallback(
    async (
      discoveryTaskId: EntityId,
      deliverableId: EntityId,
      options?: { readonly suppressRefinementBar?: boolean },
    ): Promise<AtomicCommitResult<{ readonly graph: CasaOpsGraph }>> =>
      commitAtomicGraphChange(
        (g) => {
          const removed = removeFulfills(g, discoveryTaskId, deliverableId);
          if (!removed.ok) {
            return removed;
          }
          const added = addDependency(removed.value.graph, deliverableId, discoveryTaskId);
          if (!added.ok) {
            return added;
          }
          return ok({ graph: added.value.graph });
        },
        (_output, previousGraph) => {
          const discoveryTitle = getEntityTitle(previousGraph, discoveryTaskId) ?? discoveryTaskId;
          const deliverableTitle = getEntityTitle(previousGraph, deliverableId) ?? deliverableId;
          const suppressBar = options?.suppressRefinementBar === true;
          return {
            undoLabel: `Switch "${discoveryTitle}" to prerequisite for "${deliverableTitle}"`,
            ...(suppressBar ? { suppressRefinementBar: true } : {}),
            refinement: suppressBar
              ? null
              : {
                  summary: `Switched "${discoveryTitle}" to prerequisite for "${deliverableTitle}"`,
                  targetEntityId: discoveryTaskId,
                  targetEntityType: "task",
                  showDatePresets: false,
                  showNoteAction: false,
                  promotions: [],
                },
          };
        },
      ),
    [commitAtomicGraphChange],
  );

  const unlinkDiscoveryFulfills = useCallback(
    async (
      discoveryTaskId: EntityId,
      deliverableId: EntityId,
      options?: { readonly suppressRefinementBar?: boolean },
    ): Promise<AtomicCommitResult<{ readonly graph: CasaOpsGraph }>> =>
      commitAtomicGraphChange(
        (g) => {
          const removed = removeFulfills(g, discoveryTaskId, deliverableId);
          if (!removed.ok) {
            return removed;
          }
          return ok({ graph: removed.value.graph });
        },
        (_output, previousGraph) => {
          const discoveryTitle = getEntityTitle(previousGraph, discoveryTaskId) ?? discoveryTaskId;
          const deliverableTitle = getEntityTitle(previousGraph, deliverableId) ?? deliverableId;
          const suppressBar = options?.suppressRefinementBar === true;
          return {
            undoLabel: `Unlink "${discoveryTitle}" from "${deliverableTitle}"`,
            ...(suppressBar ? { suppressRefinementBar: true } : {}),
            refinement: suppressBar
              ? null
              : {
                  summary: `Unlinked "${discoveryTitle}" from "${deliverableTitle}"`,
                  targetEntityId: discoveryTaskId,
                  targetEntityType: "task",
                  showDatePresets: false,
                  showNoteAction: false,
                  promotions: [],
                },
          };
        },
      ),
    [commitAtomicGraphChange],
  );

  const undoLastAction = useCallback(async (): Promise<boolean> => {
    const snapshot = undoSnapshotRef.current;
    if (snapshot === null) {
      return false;
    }

    const suppressBar = snapshot.suppressRefinementBarOnUndo === true;
    const result = await commitGraphMutation(
      () => ok({ graph: snapshot.previousGraph }),
      () => ({
        undoLabel: null,
        ...(suppressBar ? { suppressRefinementBar: true } : {}),
        refinement: suppressBar
          ? null
          : {
              summary: "Undone",
              targetEntityId: null,
              targetEntityType: null,
              showDatePresets: false,
              showNoteAction: false,
              promotions: [],
            },
      }),
    );
    if (result.ok) {
      if (snapshot.reopenEntityIdOnUndo !== undefined) {
        router.openInspect(snapshot.reopenEntityIdOnUndo);
      }
      if (snapshot.restoredTimelineDraftOnUndo !== undefined) {
        restoredTimelineSeqRef.current += 1;
        setRestoredTimelineDraft({
          entityId: snapshot.restoredTimelineDraftOnUndo.entityId,
          text: snapshot.restoredTimelineDraftOnUndo.text,
          seq: restoredTimelineSeqRef.current,
        });
      }
    }
    return result.ok;
  }, [commitGraphMutation, router]);

  return {
    completeOrUnlock,
    setTaskOrDeliverableInProgress,
    reopenEntity,
    handOffEntity,
    takeTurnEntity,
    updateCheckInDates,
    addNoteToEntity,
    undoRefinementNote,
    dismissCancellationReviewItem,
    dismissAllCancellationReviews,
    resumeDeferredTargets,
    confirmDeferEntity,
    requestDeferEntity,
    confirmCancelEntity,
    requestCancelEntity,
    setEntityBallInCourt,
    updateGateUnlockDate,
    switchDiscoveryFulfillsToPrerequisite,
    unlinkDiscoveryFulfills,
    undoLastAction,
  };
}

import { useCallback } from "react";
import {
  addAdvances,
  addDependency,
  addFulfills,
  addHasContact,
  addInBundle,
  addInSpace,
  addReferenceSpec,
  addTargets,
  applyRelationshipEdgeBatch,
  type BatchRelationshipEdge,
  type BulkWireGateToBundleOutput,
  type BundleContactRole,
  type BundleKind,
  bulkWireGateToBundle,
  type CasaOpsGraph,
  createBundle,
  createContact,
  createSpace,
  type DeleteChildrenPolicy,
  type DeleteEntityOptions,
  type DomainError,
  deleteEntity,
  type EntityId,
  getEntityTitle,
  getEntityType,
  getOwnRecordValue,
  ok,
  type Result,
  removeAdvances,
  removeDependency,
  removeFulfills,
  removeHasContact,
  removeInBundle,
  removeInSpace,
  removeReferenceSpec,
  removeTargets,
  setParent,
  type UpdateBundlePatch,
  type UpdateContactPatch,
  type UpdateDeliverablePatch,
  type UpdateFixturePatch,
  type UpdateGatePatch,
  type UpdateReferenceSpecPatch,
  type UpdateSpacePatch,
  type UpdateTaskPatch,
  updateBundle,
  updateBundleContactRole,
  updateContact,
  updateDeliverable,
  updateFixture,
  updateGate,
  updateReferenceSpec,
  updateSpace,
  updateTask,
} from "../../domain";
import { BUNDLE_CONTACT_ROLE_LABELS } from "../format/labels";
import { type CasaOpsProviderRuntime, formatDomainError } from "./appProviderRuntime";
import type { RefinementPromotionAction } from "./context";

export function useEntityCrudActions(runtime: CasaOpsProviderRuntime) {
  const {
    effectiveGraphRef,
    drawerStackRef,
    routeInspectIdRef,
    setErrorNotice,
    setDeleteEntityModalId,
    commitGraphMutation,
  } = runtime;

  const setEntityParent = useCallback(
    async (childId: EntityId, parentId: EntityId | null): Promise<boolean> => {
      const currentGraph = effectiveGraphRef.current;
      const title = getEntityTitle(currentGraph, childId) ?? childId;
      const parentTitle =
        parentId !== null ? (getEntityTitle(currentGraph, parentId) ?? parentId) : null;

      const result = await commitGraphMutation(
        (g, ctx) => setParent(g, childId, parentId, ctx),
        () => ({
          undoLabel: `Move ${title}`,
          refinement: {
            summary:
              parentTitle !== null
                ? `Moved ${title} under ${parentTitle}`
                : `Moved ${title} to top level`,
            targetEntityId: childId,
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

  const linkContactToEntity = useCallback(
    async (
      entityId: EntityId,
      contactId: EntityId,
      role?: BundleContactRole | null,
    ): Promise<boolean> => {
      const currentGraph = effectiveGraphRef.current;
      const contactName = currentGraph.contacts[contactId]?.name ?? contactId;
      const resolvedRole: BundleContactRole | null =
        role !== undefined
          ? role
          : getEntityType(currentGraph, entityId) === "bundle"
            ? "candidate"
            : null;
      const result = await commitGraphMutation(
        (g) => addHasContact(g, entityId, contactId, resolvedRole),
        () => ({
          undoLabel: `Link ${contactName}`,
          refinement: {
            summary: `Linked ${contactName}`,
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

  const unlinkContactFromEntity = useCallback(
    async (entityId: EntityId, contactId: EntityId): Promise<boolean> => {
      const contactName = effectiveGraphRef.current.contacts[contactId]?.name ?? contactId;
      const result = await commitGraphMutation(
        (g) => removeHasContact(g, entityId, contactId),
        () => ({
          undoLabel: `Unlink ${contactName}`,
          refinement: {
            summary: `Unlinked ${contactName}`,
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

  const updateBundleVendorRole = useCallback(
    async (bundleId: EntityId, contactId: EntityId, role: BundleContactRole): Promise<boolean> => {
      const currentGraph = effectiveGraphRef.current;
      const contactName = currentGraph.contacts[contactId]?.name ?? contactId;
      const roleLabel = BUNDLE_CONTACT_ROLE_LABELS[role];
      const hadSelectedBefore = currentGraph.edges.has_contact.some(
        (edge) => edge.entity_id === bundleId && edge.role === "selected",
      );
      const otherCandidateIds = currentGraph.edges.has_contact
        .filter(
          (edge) =>
            edge.entity_id === bundleId &&
            edge.contact_id !== contactId &&
            (edge.role === "candidate" || edge.role === null),
        )
        .map((edge) => edge.contact_id);

      const result = await commitGraphMutation(
        (g) => updateBundleContactRole(g, bundleId, contactId, role),
        () => {
          const promotions: RefinementPromotionAction[] =
            role === "selected" && !hadSelectedBefore && otherCandidateIds.length > 0
              ? [
                  {
                    label: `Mark other ${otherCandidateIds.length} candidate(s) as Rejected`,
                    kind: "reject_other_candidates",
                    bundleId,
                    candidateContactIds: otherCandidateIds,
                  },
                ]
              : [];

          return {
            undoLabel: `Mark ${contactName} as ${roleLabel}`,
            refinement: {
              summary: `Marked ${contactName} as ${roleLabel}`,
              targetEntityId: bundleId,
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

  const rejectOtherBundleCandidates = useCallback(
    async (bundleId: EntityId, candidateContactIds: readonly EntityId[]): Promise<boolean> => {
      const uniqueIds = Array.from(new Set(candidateContactIds));
      if (uniqueIds.length === 0) {
        return false;
      }

      const result = await commitGraphMutation(
        (g) => {
          let nextGraph = g;
          for (const contactId of uniqueIds) {
            const updated = updateBundleContactRole(nextGraph, bundleId, contactId, "rejected");
            if (!updated.ok) {
              return updated;
            }
            nextGraph = updated.value.graph;
          }
          return ok({ graph: nextGraph });
        },
        () => ({
          undoLabel: "Reject other candidates",
          refinement: {
            summary: `Marked ${uniqueIds.length} candidate(s) as Rejected`,
            targetEntityId: bundleId,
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

  const updateEntityTitle = useCallback(
    async (entityId: EntityId, nextTitle: string): Promise<boolean> => {
      const trimmed = nextTitle.trim();
      if (trimmed.length === 0) {
        setErrorNotice("Title cannot be empty.");
        return false;
      }

      const entityType = getEntityType(effectiveGraphRef.current, entityId);
      if (entityType === null) {
        return false;
      }

      const result = await commitGraphMutation(
        (g, ctx): Result<{ readonly graph: CasaOpsGraph }, DomainError> => {
          switch (entityType) {
            case "task":
              return updateTask(g, entityId, { title: trimmed }, ctx);
            case "deliverable":
              return updateDeliverable(g, entityId, { title: trimmed }, ctx);
            case "gate":
              return updateGate(g, entityId, { title: trimmed }, ctx);
            case "space":
              return updateSpace(g, entityId, { title: trimmed }, ctx);
            case "bundle":
              return updateBundle(g, entityId, { title: trimmed }, ctx);
            case "contact":
              return updateContact(g, entityId, { name: trimmed }, ctx);
            case "fixture":
              return updateFixture(g, entityId, { title: trimmed }, ctx);
          }
        },
        () => ({
          undoLabel: "Update title",
          refinement: {
            summary: "Updated title",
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

  const updateSpaceFields = useCallback(
    async (spaceId: EntityId, patch: UpdateSpacePatch): Promise<boolean> => {
      const title = getEntityTitle(effectiveGraphRef.current, spaceId) ?? spaceId;
      const result = await commitGraphMutation(
        (g, ctx) => updateSpace(g, spaceId, patch, ctx),
        () => ({
          undoLabel: `Update ${title}`,
          refinement: {
            summary: `Updated ${title}`,
            targetEntityId: spaceId,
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

  const updateGateFields = useCallback(
    async (gateId: EntityId, patch: UpdateGatePatch): Promise<boolean> => {
      const title = getEntityTitle(effectiveGraphRef.current, gateId) ?? gateId;
      const result = await commitGraphMutation(
        (g, ctx) => updateGate(g, gateId, patch, ctx),
        () => ({
          undoLabel: `Update ${title}`,
          refinement: {
            summary: `Updated ${title}`,
            targetEntityId: gateId,
            targetEntityType: "gate",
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

  const updateDeliverableFields = useCallback(
    async (deliverableId: EntityId, patch: UpdateDeliverablePatch): Promise<boolean> => {
      const title = getEntityTitle(effectiveGraphRef.current, deliverableId) ?? deliverableId;
      const result = await commitGraphMutation(
        (g, ctx) => updateDeliverable(g, deliverableId, patch, ctx),
        () => ({
          undoLabel: `Update ${title}`,
          refinement: {
            summary: `Updated ${title}`,
            targetEntityId: deliverableId,
            targetEntityType: "deliverable",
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

  const updateTaskFields = useCallback(
    async (taskId: EntityId, patch: UpdateTaskPatch): Promise<boolean> => {
      const title = getEntityTitle(effectiveGraphRef.current, taskId) ?? taskId;
      const result = await commitGraphMutation(
        (g, ctx) => updateTask(g, taskId, patch, ctx),
        () => ({
          undoLabel: `Update ${title}`,
          refinement: {
            summary: `Updated ${title}`,
            targetEntityId: taskId,
            targetEntityType: "task",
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

  const updateBundleFields = useCallback(
    async (bundleId: EntityId, patch: UpdateBundlePatch): Promise<boolean> => {
      const title = getEntityTitle(effectiveGraphRef.current, bundleId) ?? bundleId;
      const result = await commitGraphMutation(
        (g, ctx) => updateBundle(g, bundleId, patch, ctx),
        () => ({
          undoLabel: `Update ${title}`,
          refinement: {
            summary: `Updated ${title}`,
            targetEntityId: bundleId,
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

  const updateContactFields = useCallback(
    async (contactId: EntityId, patch: UpdateContactPatch): Promise<boolean> => {
      const title = getEntityTitle(effectiveGraphRef.current, contactId) ?? contactId;
      const result = await commitGraphMutation(
        (g, ctx) => updateContact(g, contactId, patch, ctx),
        () => ({
          undoLabel: `Update ${title}`,
          refinement: {
            summary: `Updated ${title}`,
            targetEntityId: contactId,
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

  const addDependencyEdge = useCallback(
    async (fromId: EntityId, toId: EntityId): Promise<boolean> => {
      const result = await commitGraphMutation(
        (g) => addDependency(g, fromId, toId),
        () => ({
          undoLabel: "Add blocker link",
          refinement: {
            summary: "Added blocker link",
            targetEntityId: fromId,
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

  const removeDependencyEdge = useCallback(
    async (fromId: EntityId, toId: EntityId): Promise<boolean> => {
      const result = await commitGraphMutation(
        (g) => removeDependency(g, fromId, toId),
        () => ({
          undoLabel: "Remove blocker link",
          refinement: {
            summary: "Removed blocker link",
            targetEntityId: fromId,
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

  const addFulfillsEdge = useCallback(
    async (taskId: EntityId, deliverableId: EntityId): Promise<boolean> => {
      const result = await commitGraphMutation(
        (g) => addFulfills(g, taskId, deliverableId),
        () => ({
          undoLabel: "Link delivery step",
          refinement: {
            summary: "Linked delivery step",
            targetEntityId: deliverableId,
            targetEntityType: "deliverable",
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

  const removeFulfillsEdge = useCallback(
    async (taskId: EntityId, deliverableId: EntityId): Promise<boolean> => {
      const result = await commitGraphMutation(
        (g) => removeFulfills(g, taskId, deliverableId),
        () => ({
          undoLabel: "Unlink delivery step",
          refinement: {
            summary: "Unlinked delivery step",
            targetEntityId: deliverableId,
            targetEntityType: "deliverable",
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

  const addAdvancesEdge = useCallback(
    async (taskId: EntityId, gateId: EntityId): Promise<boolean> => {
      const result = await commitGraphMutation(
        (g) => addAdvances(g, taskId, gateId),
        () => ({
          undoLabel: "Link advancing action",
          refinement: {
            summary: "Linked advancing action",
            targetEntityId: gateId,
            targetEntityType: "gate",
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

  const removeAdvancesEdge = useCallback(
    async (taskId: EntityId, gateId: EntityId): Promise<boolean> => {
      const result = await commitGraphMutation(
        (g) => removeAdvances(g, taskId, gateId),
        () => ({
          undoLabel: "Unlink advancing action",
          refinement: {
            summary: "Unlinked advancing action",
            targetEntityId: gateId,
            targetEntityType: "gate",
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

  const addInSpaceEdge = useCallback(
    async (entityId: EntityId, spaceId: EntityId): Promise<boolean> => {
      const spaceTitle = getEntityTitle(effectiveGraphRef.current, spaceId) ?? spaceId;
      const result = await commitGraphMutation(
        (g) => addInSpace(g, entityId, spaceId),
        () => ({
          undoLabel: `Add to ${spaceTitle}`,
          refinement: {
            summary: `Added to ${spaceTitle}`,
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

  const removeInSpaceEdge = useCallback(
    async (entityId: EntityId, spaceId: EntityId): Promise<boolean> => {
      const spaceTitle = getEntityTitle(effectiveGraphRef.current, spaceId) ?? spaceId;
      const result = await commitGraphMutation(
        (g) => removeInSpace(g, entityId, spaceId),
        () => ({
          undoLabel: `Remove from ${spaceTitle}`,
          refinement: {
            summary: `Removed from ${spaceTitle}`,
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

  const addInBundleEdge = useCallback(
    async (entityId: EntityId, bundleId: EntityId): Promise<boolean> => {
      const bundleTitle = getEntityTitle(effectiveGraphRef.current, bundleId) ?? bundleId;
      const result = await commitGraphMutation(
        (g) => addInBundle(g, entityId, bundleId),
        () => ({
          undoLabel: `Add to ${bundleTitle}`,
          refinement: {
            summary: `Added to ${bundleTitle}`,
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

  const removeInBundleEdge = useCallback(
    async (entityId: EntityId, bundleId: EntityId): Promise<boolean> => {
      const bundleTitle = getEntityTitle(effectiveGraphRef.current, bundleId) ?? bundleId;
      const result = await commitGraphMutation(
        (g) => removeInBundle(g, entityId, bundleId),
        () => ({
          undoLabel: `Remove from ${bundleTitle}`,
          refinement: {
            summary: `Removed from ${bundleTitle}`,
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

  const addRelationshipEdges = useCallback(
    async (
      edges: readonly BatchRelationshipEdge[],
      feedback: {
        readonly summary: string;
        readonly undoLabel: string;
        readonly targetEntityId: EntityId | null;
        readonly targetEntityType?: "task" | "gate" | "deliverable" | null;
      },
    ): Promise<boolean> => {
      if (edges.length === 0) {
        return true;
      }
      const result = await commitGraphMutation(
        (g) => applyRelationshipEdgeBatch(g, edges),
        () => ({
          undoLabel: feedback.undoLabel,
          refinement: {
            summary: feedback.summary,
            targetEntityId: feedback.targetEntityId,
            targetEntityType: feedback.targetEntityType ?? null,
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

  const addSpaceSpec = useCallback(
    async (
      spaceId: EntityId,
      input: {
        readonly kind: "note" | "link";
        readonly label: string;
        readonly value: string;
      },
    ): Promise<boolean> => {
      const result = await commitGraphMutation(
        (g, ctx) =>
          addReferenceSpec(
            g,
            {
              entity_id: spaceId,
              kind: input.kind,
              label: input.label,
              value: input.value,
            },
            ctx,
          ),
        () => ({
          undoLabel: `Add spec ${input.label.trim()}`,
          refinement: {
            summary: `Added spec ${input.label.trim()}`,
            targetEntityId: spaceId,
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

  const updateSpaceSpec = useCallback(
    async (specId: EntityId, patch: UpdateReferenceSpecPatch): Promise<boolean> => {
      const existing = effectiveGraphRef.current.reference_specs.find((s) => s.id === specId);
      const label = patch.label?.trim() || existing?.label || "spec";
      const result = await commitGraphMutation(
        (g, ctx) => updateReferenceSpec(g, specId, patch, ctx),
        () => ({
          undoLabel: `Update ${label}`,
          refinement: {
            summary: `Updated ${label}`,
            targetEntityId: existing?.entity_id ?? null,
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

  const removeSpaceSpec = useCallback(
    async (specId: EntityId): Promise<boolean> => {
      const existing = effectiveGraphRef.current.reference_specs.find((s) => s.id === specId);
      const label = existing?.label ?? "spec";
      const result = await commitGraphMutation(
        (g) => removeReferenceSpec(g, specId),
        () => ({
          undoLabel: `Delete ${label}`,
          refinement: {
            summary: `Deleted ${label}`,
            targetEntityId: existing?.entity_id ?? null,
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

  const commitBulkWireGateToBundle = useCallback(
    async (
      gateId: EntityId,
      bundleId: EntityId,
      targetIds: readonly EntityId[],
    ): Promise<
      | { readonly ok: true; readonly output: BulkWireGateToBundleOutput }
      | { readonly ok: false; readonly message: string }
    > => {
      const currentGraph = effectiveGraphRef.current;
      const gateTitle = getEntityTitle(currentGraph, gateId) ?? gateId;
      const bundleTitle = getEntityTitle(currentGraph, bundleId) ?? bundleId;
      let domainErrorMessage: string | null = null;

      const result = await commitGraphMutation(
        (g, ctx) => {
          const wired = bulkWireGateToBundle(g, gateId, bundleId, targetIds, ctx);
          if (!wired.ok) {
            domainErrorMessage = formatDomainError(wired.error);
          }
          return wired;
        },
        (output) => ({
          undoLabel: `Link ${gateTitle} to ${bundleTitle}`,
          refinement: {
            summary: `Linked ${gateTitle} to ${output.wired_ids.length} item(s) in ${bundleTitle}`,
            targetEntityId: bundleId,
            targetEntityType: null,
            showDatePresets: false,
            showNoteAction: false,
            promotions: [],
          },
        }),
      );

      if (!result.ok) {
        return { ok: false, message: domainErrorMessage ?? "Could not link gate to bundle." };
      }
      return { ok: true, output: result.output };
    },
    [commitGraphMutation],
  );

  const deleteEntityWithPolicy = useCallback(
    async (
      entityId: EntityId,
      policy: DeleteChildrenPolicy,
      spaceOptions?: Omit<DeleteEntityOptions, "children_policy">,
    ): Promise<
      | { readonly ok: true; readonly deletedIds: readonly EntityId[] }
      | { readonly ok: false; readonly message: string }
    > => {
      const currentGraph = effectiveGraphRef.current;
      const title = getEntityTitle(currentGraph, entityId) ?? entityId;
      const prevStack = drawerStackRef.current;
      const prevInspect = routeInspectIdRef.current;
      const hadInspectBefore = prevStack.length > 0 || prevInspect !== null;
      let domainErrorMessage: string | null = null;

      const result = await commitGraphMutation(
        (g, ctx) => {
          const deleted = deleteEntity(g, entityId, ctx, {
            children_policy: policy,
            ...(spaceOptions ?? {}),
          });
          if (!deleted.ok) {
            domainErrorMessage = formatDomainError(deleted.error);
          }
          return deleted;
        },
        (output) => {
          const deletedSet = new Set(output.deleted_ids);
          const remainingStack = prevStack.filter((id) => !deletedSet.has(id));
          const closedDrawer =
            hadInspectBefore &&
            remainingStack.length === 0 &&
            (prevInspect === null || deletedSet.has(prevInspect));

          const nestedCount = Math.max(0, output.deleted_ids.length - 1);
          const summary =
            nestedCount > 0
              ? `Deleted ${title} and ${nestedCount} nested ${nestedCount === 1 ? "item" : "items"}`
              : `Deleted ${title}`;

          return {
            undoLabel: `Delete ${title}`,
            ...(closedDrawer ? { reopenEntityIdOnUndo: entityId } : {}),
            localDeletedIds: output.deleted_ids,
            refinement: {
              summary,
              targetEntityId: null,
              targetEntityType: null,
              showDatePresets: false,
              showNoteAction: false,
              promotions: [],
            },
          };
        },
      );

      if (!result.ok) {
        return { ok: false, message: domainErrorMessage ?? "Could not delete item." };
      }
      setDeleteEntityModalId((prev) => (prev === entityId ? null : prev));
      return { ok: true, deletedIds: result.output.deleted_ids };
    },
    [commitGraphMutation],
  );

  // Fixture, TARGETS, and Blueprint Map mutations
  const updateFixtureFields = useCallback(
    async (fixtureId: EntityId, patch: UpdateFixturePatch): Promise<boolean> => {
      const title =
        getOwnRecordValue(effectiveGraphRef.current.fixtures, fixtureId)?.title ?? fixtureId;
      const result = await commitGraphMutation(
        (g, ctx) => updateFixture(g, fixtureId, patch, ctx),
        () => ({
          undoLabel: `Update ${title}`,
          refinement: {
            summary: `Updated ${title}`,
            targetEntityId: null,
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

  const addTargetsEdge = useCallback(
    async (deliverableId: EntityId, fixtureId: EntityId): Promise<boolean> => {
      const delivTitle = getEntityTitle(effectiveGraphRef.current, deliverableId) ?? deliverableId;
      const fixtureTitle =
        getOwnRecordValue(effectiveGraphRef.current.fixtures, fixtureId)?.title ?? fixtureId;
      const result = await commitGraphMutation(
        (g) => addTargets(g, deliverableId, fixtureId),
        () => ({
          undoLabel: `Link ${fixtureTitle}`,
          refinement: {
            summary: `Linked ${delivTitle} to ${fixtureTitle}`,
            targetEntityId: null,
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

  const removeTargetsEdge = useCallback(
    async (deliverableId: EntityId, fixtureId: EntityId): Promise<boolean> => {
      const fixtureTitle =
        getOwnRecordValue(effectiveGraphRef.current.fixtures, fixtureId)?.title ?? fixtureId;
      const result = await commitGraphMutation(
        (g) => removeTargets(g, deliverableId, fixtureId),
        () => ({
          undoLabel: `Unlink from ${fixtureTitle}`,
          refinement: {
            summary: `Unlinked from ${fixtureTitle}`,
            targetEntityId: null,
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

  const createSpaceEntity = useCallback(
    async (input: {
      readonly title: string;
      readonly description?: string;
      readonly parentId?: EntityId | null;
    }): Promise<
      | { readonly ok: true; readonly entityId: EntityId }
      | { readonly ok: false; readonly message: string }
    > => {
      const trimmedTitle = input.title.trim();
      if (trimmedTitle.length === 0) {
        return { ok: false, message: "Title is required." };
      }
      let domainErrorMessage: string | null = null;
      const result = await commitGraphMutation(
        (g, ctx) => {
          const created = createSpace(
            g,
            {
              title: trimmedTitle,
              ...(input.description !== undefined ? { description: input.description } : {}),
              parent_id: input.parentId ?? null,
            },
            ctx,
          );
          if (!created.ok) {
            domainErrorMessage = formatDomainError(created.error);
            return created;
          }
          return ok({ graph: created.value.graph, entityId: created.value.entity.id });
        },
        (output) => ({
          undoLabel: `Create ${trimmedTitle}`,
          refinement: {
            summary: `Created ${trimmedTitle}`,
            targetEntityId: output.entityId,
            targetEntityType: null,
            showDatePresets: false,
            showNoteAction: false,
            promotions: [],
          },
        }),
      );
      if (!result.ok) {
        return { ok: false, message: domainErrorMessage ?? "Could not create space." };
      }
      return { ok: true, entityId: result.output.entityId };
    },
    [commitGraphMutation],
  );

  const createBundleEntity = useCallback(
    async (input: {
      readonly title: string;
      readonly kind: BundleKind;
      readonly description?: string;
      readonly notes?: string;
    }): Promise<
      | { readonly ok: true; readonly entityId: EntityId }
      | { readonly ok: false; readonly message: string }
    > => {
      const trimmedTitle = input.title.trim();
      if (trimmedTitle.length === 0) {
        return { ok: false, message: "Title is required." };
      }
      let domainErrorMessage: string | null = null;
      const result = await commitGraphMutation(
        (g, ctx) => {
          const created = createBundle(
            g,
            {
              title: trimmedTitle,
              kind: input.kind,
              ...(input.description !== undefined ? { description: input.description } : {}),
              ...(input.notes !== undefined ? { notes: input.notes } : {}),
            },
            ctx,
          );
          if (!created.ok) {
            domainErrorMessage = formatDomainError(created.error);
            return created;
          }
          return ok({ graph: created.value.graph, entityId: created.value.entity.id });
        },
        (output) => ({
          undoLabel: `Create ${trimmedTitle}`,
          refinement: {
            summary: `Created ${trimmedTitle}`,
            targetEntityId: output.entityId,
            targetEntityType: null,
            showDatePresets: false,
            showNoteAction: false,
            promotions: [],
          },
        }),
      );
      if (!result.ok) {
        return { ok: false, message: domainErrorMessage ?? "Could not create bundle." };
      }
      return { ok: true, entityId: result.output.entityId };
    },
    [commitGraphMutation],
  );

  const createContactEntity = useCallback(
    async (input: {
      readonly name: string;
      readonly roleOrTrade?: string;
      readonly phone?: string;
      readonly email?: string;
      readonly notes?: string;
      readonly autoLink?: {
        readonly entityId: EntityId;
        readonly role?: BundleContactRole | null;
      };
    }): Promise<
      | { readonly ok: true; readonly entityId: EntityId }
      | { readonly ok: false; readonly message: string }
    > => {
      const trimmedName = input.name.trim();
      if (trimmedName.length === 0) {
        return { ok: false, message: "Name is required." };
      }
      let domainErrorMessage: string | null = null;
      const result = await commitGraphMutation(
        (g, ctx) => {
          const created = createContact(
            g,
            {
              name: trimmedName,
              ...(input.roleOrTrade !== undefined ? { role_or_trade: input.roleOrTrade } : {}),
              ...(input.phone !== undefined ? { phone: input.phone } : {}),
              ...(input.email !== undefined ? { email: input.email } : {}),
              ...(input.notes !== undefined ? { notes: input.notes } : {}),
            },
            ctx,
          );
          if (!created.ok) {
            domainErrorMessage = formatDomainError(created.error);
            return created;
          }
          let nextGraph = created.value.graph;
          const createdId = created.value.entity.id;

          if (input.autoLink !== undefined) {
            const targetType = getEntityType(nextGraph, input.autoLink.entityId);
            const resolvedRole: BundleContactRole | null =
              input.autoLink.role !== undefined
                ? input.autoLink.role
                : targetType === "bundle"
                  ? "candidate"
                  : null;
            const linked = addHasContact(
              nextGraph,
              input.autoLink.entityId,
              createdId,
              resolvedRole,
            );
            if (!linked.ok) {
              domainErrorMessage = formatDomainError(linked.error);
              return linked;
            }
            nextGraph = linked.value.graph;
          }

          return ok({ graph: nextGraph, entityId: createdId });
        },
        (output) => ({
          undoLabel: `Create ${trimmedName}`,
          refinement: {
            summary: `Created ${trimmedName}`,
            targetEntityId: output.entityId,
            targetEntityType: null,
            showDatePresets: false,
            showNoteAction: false,
            promotions: [],
          },
        }),
      );
      if (!result.ok) {
        return { ok: false, message: domainErrorMessage ?? "Could not create contact." };
      }
      return { ok: true, entityId: result.output.entityId };
    },
    [commitGraphMutation],
  );

  return {
    setEntityParent,
    linkContactToEntity,
    unlinkContactFromEntity,
    updateBundleVendorRole,
    rejectOtherBundleCandidates,
    updateEntityTitle,
    updateSpaceFields,
    updateGateFields,
    updateDeliverableFields,
    updateTaskFields,
    updateBundleFields,
    updateContactFields,
    addDependencyEdge,
    removeDependencyEdge,
    addFulfillsEdge,
    removeFulfillsEdge,
    addAdvancesEdge,
    removeAdvancesEdge,
    addInSpaceEdge,
    removeInSpaceEdge,
    addInBundleEdge,
    removeInBundleEdge,
    addRelationshipEdges,
    addSpaceSpec,
    updateSpaceSpec,
    removeSpaceSpec,
    commitBulkWireGateToBundle,
    deleteEntityWithPolicy,
    updateFixtureFields,
    addTargetsEdge,
    removeTargetsEdge,
    createSpaceEntity,
    createBundleEntity,
    createContactEntity,
  };
}

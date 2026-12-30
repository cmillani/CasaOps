import { useCallback } from "react";
import {
  acceptAllReviewRegions,
  addFloorPlan,
  addWorkOnFixture,
  applyMapLink,
  commitBlueprintImport,
  confirmRegion,
  createFixture,
  createRegion,
  createSpace,
  deleteFloorPlan,
  deleteRegion,
  type EntityId,
  err,
  getOwnRecordValue,
  keepReviewedRegion,
  type MediaRef,
  moveFixtureToSpace,
  type NormalizedPoint,
  ok,
  type PlannedBlueprintImport,
  type RegionKind,
  type RoomBindingChoice,
  rejectSuggestedRegion,
  renameFloorPlan,
  reorderFloorPlans,
  replaceFloorPlanMedia,
  type UmbrellaSpaceChoice,
  updateRegionGeometry,
  updateRegionMetadata,
} from "../../domain";
import type { LoadedPlanImage } from "../blueprint/planMediaLoader";
import { type CasaOpsProviderRuntime, formatDomainError } from "./appProviderRuntime";
import type { RefinementState } from "./context";

export function useBlueprintActions(runtime: CasaOpsProviderRuntime) {
  const {
    mediaStoreRef,
    effectiveGraphRef,
    refinementRef,
    pendingMediaPutIdsRef,
    setErrorNotice,
    setRefinement,
    bumpMediaRevision,
    nextRefinementId,
    commitGraphMutation,
  } = runtime;

  const putBlueprintMedia = useCallback(
    async (ref: Pick<MediaRef, "id" | "sha256" | "mime">, blob: Blob): Promise<boolean> => {
      const putRes = await mediaStoreRef.current.put(ref, blob);
      if (!putRes.ok) {
        setErrorNotice(putRes.error.message);
        return false;
      }
      bumpMediaRevision();
      return true;
    },
    [bumpMediaRevision],
  );

  const addBlueprintFloor = useCallback(
    async (input: {
      readonly loadedImage: LoadedPlanImage;
      readonly label: string;
      readonly order: number;
      readonly umbrellaSpace: UmbrellaSpaceChoice;
      readonly importPlan: PlannedBlueprintImport | null;
    }): Promise<
      | { readonly ok: true; readonly floorId: EntityId }
      | { readonly ok: false; readonly message: string }
    > => {
      const pendingId = input.loadedImage.media.id;
      pendingMediaPutIdsRef.current.add(pendingId);
      try {
        const putRes = await mediaStoreRef.current.put(
          {
            id: pendingId,
            sha256: input.loadedImage.media.sha256,
            mime: input.loadedImage.media.mime,
          },
          input.loadedImage.blob,
        );
        if (!putRes.ok) {
          setErrorNotice(putRes.error.message);
          return { ok: false, message: putRes.error.message };
        }
        bumpMediaRevision();

        let domainErrorMessage: string | null = null;
        const result = await commitGraphMutation(
          (g, ctx) => {
            if (input.importPlan !== null) {
              const committed = commitBlueprintImport(g, input.importPlan, ctx);
              if (!committed.ok) {
                domainErrorMessage = formatDomainError(committed.error);
                return committed;
              }
              const firstFloorId = committed.value.created_floor_ids[0];
              if (firstFloorId === undefined) {
                return err({ code: "INVALID_FIELD", message: "No floor plan was created." });
              }
              return ok({ graph: committed.value.graph, floorId: firstFloorId });
            }

            let nextGraph = g;
            let spaceId: EntityId | undefined;
            if (input.umbrellaSpace.mode === "create_space") {
              const spRes = createSpace(nextGraph, { title: input.umbrellaSpace.title }, ctx);
              if (!spRes.ok) {
                domainErrorMessage = formatDomainError(spRes.error);
                return spRes;
              }
              nextGraph = spRes.value.graph;
              spaceId = spRes.value.entity.id;
            } else if (input.umbrellaSpace.mode === "bind_existing") {
              spaceId = input.umbrellaSpace.space_id;
            }

            const floorRes = addFloorPlan(
              nextGraph,
              {
                label: input.label,
                order: input.order,
                ...(spaceId !== undefined ? { space_id: spaceId } : {}),
                media: input.loadedImage.media,
              },
              ctx,
            );
            if (!floorRes.ok) {
              domainErrorMessage = formatDomainError(floorRes.error);
              return floorRes;
            }
            return ok({ graph: floorRes.value.graph, floorId: floorRes.value.floor_plan.id });
          },
          () => ({
            undoLabel: `Add floor ${input.label}`,
            refinement: {
              summary: `Added floor "${input.label}"`,
              targetEntityId: null,
              targetEntityType: null,
              showDatePresets: false,
              showNoteAction: false,
              promotions: [],
            },
          }),
        );

        if (!result.ok) {
          return { ok: false, message: domainErrorMessage ?? "Could not add floor plan." };
        }
        return { ok: true, floorId: result.output.floorId };
      } finally {
        pendingMediaPutIdsRef.current.delete(pendingId);
      }
    },
    [bumpMediaRevision, commitGraphMutation],
  );

  const replaceBlueprintFloorMedia = useCallback(
    async (
      floorId: EntityId,
      loadedImage: LoadedPlanImage,
      isSameHash: boolean,
    ): Promise<
      | { readonly ok: true; readonly flaggedCount: number; readonly isSameHash: boolean }
      | { readonly ok: false; readonly message: string }
    > => {
      const existingFloor = effectiveGraphRef.current.floor_plans.find((f) => f.id === floorId);
      if (existingFloor === undefined) {
        return { ok: false, message: "Floor plan not found." };
      }

      if (isSameHash || existingFloor.media.sha256 === loadedImage.media.sha256) {
        // Spec §5.4: Same image re-uploaded -> storage-only operation, zero graph mutation
        const putRes = await mediaStoreRef.current.put(
          {
            id: existingFloor.media.id,
            sha256: existingFloor.media.sha256,
            mime: existingFloor.media.mime,
          },
          loadedImage.blob,
        );
        if (!putRes.ok) {
          setErrorNotice(putRes.error.message);
          return { ok: false, message: putRes.error.message };
        }
        bumpMediaRevision();
        const notice: RefinementState = {
          id: nextRefinementId(),
          summary: `Restored plan image for "${existingFloor.label}"`,
          targetEntityId: null,
          targetEntityType: null,
          showDatePresets: false,
          showNoteAction: false,
          canUndo: false,
          undoLabel: null,
          promotions: [],
        };
        refinementRef.current = notice;
        setRefinement(notice);
        return { ok: true, flaggedCount: 0, isSameHash: true };
      }

      const pendingId = loadedImage.media.id;
      pendingMediaPutIdsRef.current.add(pendingId);
      try {
        const putRes = await mediaStoreRef.current.put(
          {
            id: pendingId,
            sha256: loadedImage.media.sha256,
            mime: loadedImage.media.mime,
          },
          loadedImage.blob,
        );
        if (!putRes.ok) {
          setErrorNotice(putRes.error.message);
          return { ok: false, message: putRes.error.message };
        }
        bumpMediaRevision();

        let domainErrorMessage: string | null = null;
        const result = await commitGraphMutation(
          (g, ctx) => {
            const res = replaceFloorPlanMedia(g, floorId, loadedImage.media, ctx);
            if (!res.ok) {
              domainErrorMessage = formatDomainError(res.error);
            }
            return res;
          },
          (output) => ({
            undoLabel: `Replace ${existingFloor.label} plan`,
            refinement: {
              summary:
                output.flagged_region_count > 0
                  ? `Replaced plan for "${existingFloor.label}" — ${output.flagged_region_count} ${output.flagged_region_count === 1 ? "region needs" : "regions need"} review`
                  : `Replaced plan image for "${existingFloor.label}"`,
              targetEntityId: null,
              targetEntityType: null,
              showDatePresets: false,
              showNoteAction: false,
              promotions: [],
            },
          }),
        );

        if (!result.ok) {
          return { ok: false, message: domainErrorMessage ?? "Could not replace plan image." };
        }
        return {
          ok: true,
          flaggedCount: result.output.flagged_region_count,
          isSameHash: false,
        };
      } finally {
        pendingMediaPutIdsRef.current.delete(pendingId);
      }
    },
    [bumpMediaRevision, commitGraphMutation, nextRefinementId],
  );

  const applyBlueprintDetection = useCallback(
    async (
      importPlan: PlannedBlueprintImport,
    ): Promise<{ readonly ok: true } | { readonly ok: false; readonly message: string }> => {
      let domainErrorMessage: string | null = null;
      const result = await commitGraphMutation(
        (g, ctx) => {
          const res = commitBlueprintImport(g, importPlan, ctx);
          if (!res.ok) {
            domainErrorMessage = formatDomainError(res.error);
          }
          return res;
        },
        () => ({
          undoLabel: "Apply detection file",
          refinement: {
            summary: "Applied detection file",
            targetEntityId: null,
            targetEntityType: null,
            showDatePresets: false,
            showNoteAction: false,
            promotions: [],
          },
        }),
      );
      if (!result.ok) {
        return { ok: false, message: domainErrorMessage ?? "Could not apply detection file." };
      }
      return { ok: true };
    },
    [commitGraphMutation],
  );

  const renameBlueprintFloor = useCallback(
    async (floorId: EntityId, label: string): Promise<boolean> => {
      const res = await commitGraphMutation(
        (g) => renameFloorPlan(g, floorId, label),
        () => ({
          undoLabel: `Rename floor to ${label.trim()}`,
          refinement: {
            summary: `Renamed floor to "${label.trim()}"`,
            targetEntityId: null,
            targetEntityType: null,
            showDatePresets: false,
            showNoteAction: false,
            promotions: [],
          },
        }),
      );
      return res.ok;
    },
    [commitGraphMutation],
  );

  const reorderBlueprintFloors = useCallback(
    async (orderedFloorIds: readonly EntityId[]): Promise<boolean> => {
      const res = await commitGraphMutation(
        (g) => reorderFloorPlans(g, orderedFloorIds),
        () => ({
          undoLabel: "Reorder floors",
          refinement: {
            summary: "Updated floor order",
            targetEntityId: null,
            targetEntityType: null,
            showDatePresets: false,
            showNoteAction: false,
            promotions: [],
          },
        }),
      );
      return res.ok;
    },
    [commitGraphMutation],
  );

  const deleteBlueprintFloor = useCallback(
    async (floorId: EntityId): Promise<boolean> => {
      const floorLabel =
        effectiveGraphRef.current.floor_plans.find((f) => f.id === floorId)?.label ?? "floor";
      const res = await commitGraphMutation(
        (g) => deleteFloorPlan(g, floorId),
        () => ({
          undoLabel: `Delete floor ${floorLabel}`,
          refinement: {
            summary: `Deleted floor "${floorLabel}"`,
            targetEntityId: null,
            targetEntityType: null,
            showDatePresets: false,
            showNoteAction: false,
            promotions: [],
          },
        }),
      );
      return res.ok;
    },
    [commitGraphMutation],
  );

  const confirmBlueprintRegion = useCallback(
    async (regionId: EntityId, spaceId?: EntityId): Promise<boolean> => {
      const label =
        effectiveGraphRef.current.regions.find((r) => r.id === regionId)?.label ?? "region";
      const res = await commitGraphMutation(
        (g, ctx) =>
          confirmRegion(
            g,
            regionId,
            spaceId !== undefined ? { space_id: spaceId } : undefined,
            ctx,
          ),
        () => ({
          undoLabel: `Confirm ${label}`,
          refinement: {
            summary: `Confirmed "${label}"`,
            targetEntityId: null,
            targetEntityType: null,
            showDatePresets: false,
            showNoteAction: false,
            promotions: [],
          },
        }),
      );
      return res.ok;
    },
    [commitGraphMutation],
  );

  const rejectBlueprintRegion = useCallback(
    async (regionId: EntityId): Promise<boolean> => {
      const label =
        effectiveGraphRef.current.regions.find((r) => r.id === regionId)?.label ?? "region";
      const res = await commitGraphMutation(
        (g) => rejectSuggestedRegion(g, regionId),
        () => ({
          undoLabel: `Reject ${label}`,
          refinement: {
            summary: `Rejected "${label}"`,
            targetEntityId: null,
            targetEntityType: null,
            showDatePresets: false,
            showNoteAction: false,
            promotions: [],
          },
        }),
      );
      return res.ok;
    },
    [commitGraphMutation],
  );

  const keepBlueprintRegion = useCallback(
    async (regionId: EntityId): Promise<boolean> => {
      const label =
        effectiveGraphRef.current.regions.find((r) => r.id === regionId)?.label ?? "region";
      const res = await commitGraphMutation(
        (g) => keepReviewedRegion(g, regionId),
        () => ({
          undoLabel: `Keep ${label}`,
          refinement: {
            summary: `Kept "${label}"`,
            targetEntityId: null,
            targetEntityType: null,
            showDatePresets: false,
            showNoteAction: false,
            promotions: [],
          },
        }),
      );
      return res.ok;
    },
    [commitGraphMutation],
  );

  const acceptAllBlueprintReview = useCallback(
    async (
      floorId?: EntityId,
    ): Promise<
      | {
          readonly ok: true;
          readonly confirmedCount: number;
          readonly keptCount: number;
          readonly skippedNeedsSpaceCount: number;
        }
      | { readonly ok: false; readonly message: string }
    > => {
      let domainErrorMessage: string | null = null;
      const res = await commitGraphMutation(
        (g, ctx) => {
          const accepted = acceptAllReviewRegions(g, floorId, ctx);
          if (!accepted.ok) {
            domainErrorMessage = formatDomainError(accepted.error);
          }
          return accepted;
        },
        (output) => {
          const doneCount = output.confirmed_count + output.kept_count;
          const skippedCount = output.skipped_needs_space_region_ids.length;
          const summary =
            skippedCount > 0
              ? `Reviewed ${doneCount} ${doneCount === 1 ? "region" : "regions"} · ${skippedCount} need a room`
              : `Reviewed ${doneCount} ${doneCount === 1 ? "region" : "regions"}`;
          return {
            undoLabel: "Accept all reviewed regions",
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
      if (!res.ok) {
        return { ok: false, message: domainErrorMessage ?? "Could not accept review queue." };
      }
      return {
        ok: true,
        confirmedCount: res.output.confirmed_count,
        keptCount: res.output.kept_count,
        skippedNeedsSpaceCount: res.output.skipped_needs_space_region_ids.length,
      };
    },
    [commitGraphMutation],
  );

  const updateBlueprintRegionGeometry = useCallback(
    async (regionId: EntityId, polygon: readonly NormalizedPoint[]): Promise<boolean> => {
      const label =
        effectiveGraphRef.current.regions.find((r) => r.id === regionId)?.label ?? "region";
      const res = await commitGraphMutation(
        (g) => updateRegionGeometry(g, regionId, polygon),
        () => ({
          undoLabel: `Edit ${label} shape`,
          refinement: {
            summary: `Updated "${label}" shape`,
            targetEntityId: null,
            targetEntityType: null,
            showDatePresets: false,
            showNoteAction: false,
            promotions: [],
          },
        }),
      );
      return res.ok;
    },
    [commitGraphMutation],
  );

  const updateBlueprintRegionMeta = useCallback(
    async (
      regionId: EntityId,
      patch: {
        readonly label?: string;
        readonly kind?: RegionKind;
        readonly bound_entity_id?: EntityId | null;
      },
    ): Promise<boolean> => {
      const label =
        effectiveGraphRef.current.regions.find((r) => r.id === regionId)?.label ?? "region";
      const res = await commitGraphMutation(
        (g) => updateRegionMetadata(g, regionId, patch),
        () => ({
          undoLabel: `Update ${label}`,
          refinement: {
            summary: `Updated "${patch.label?.trim() || label}"`,
            targetEntityId: null,
            targetEntityType: null,
            showDatePresets: false,
            showNoteAction: false,
            promotions: [],
          },
        }),
      );
      return res.ok;
    },
    [commitGraphMutation],
  );

  const deleteBlueprintRegion = useCallback(
    async (regionId: EntityId): Promise<boolean> => {
      const label =
        effectiveGraphRef.current.regions.find((r) => r.id === regionId)?.label ?? "region";
      const res = await commitGraphMutation(
        (g) => deleteRegion(g, regionId),
        () => ({
          undoLabel: `Delete region ${label}`,
          refinement: {
            summary: `Deleted region "${label}"`,
            targetEntityId: null,
            targetEntityType: null,
            showDatePresets: false,
            showNoteAction: false,
            promotions: [],
          },
        }),
      );
      return res.ok;
    },
    [commitGraphMutation],
  );

  const createDrawnBlueprintRoom = useCallback(
    async (
      floorId: EntityId,
      polygon: readonly NormalizedPoint[],
      label: string,
      choice: RoomBindingChoice,
    ): Promise<
      | { readonly ok: true; readonly regionId: EntityId }
      | { readonly ok: false; readonly message: string }
    > => {
      let domainErrorMessage: string | null = null;
      const res = await commitGraphMutation(
        (g, ctx) => {
          let nextGraph = g;
          let boundSpaceId: EntityId | undefined;
          const floor = nextGraph.floor_plans.find((f) => f.id === floorId);
          if (choice.mode === "bind_existing") {
            boundSpaceId = choice.space_id;
          } else if (choice.mode === "create_space") {
            const spRes = createSpace(
              nextGraph,
              {
                title: choice.title,
                ...(floor?.space_id !== undefined ? { parent_id: floor.space_id } : {}),
              },
              ctx,
            );
            if (!spRes.ok) {
              domainErrorMessage = formatDomainError(spRes.error);
              return spRes;
            }
            nextGraph = spRes.value.graph;
            boundSpaceId = spRes.value.entity.id;
          }
          const regRes = createRegion(
            nextGraph,
            {
              floor_id: floorId,
              kind: "room",
              polygon,
              label,
              ...(boundSpaceId !== undefined ? { bound_entity_id: boundSpaceId } : {}),
            },
            ctx,
          );
          if (!regRes.ok) {
            domainErrorMessage = formatDomainError(regRes.error);
            return regRes;
          }
          return ok({ graph: regRes.value.graph, regionId: regRes.value.region.id });
        },
        () => ({
          undoLabel: `Draw room ${label}`,
          refinement: {
            summary: `Added room "${label}"`,
            targetEntityId: null,
            targetEntityType: null,
            showDatePresets: false,
            showNoteAction: false,
            promotions: [],
          },
        }),
      );
      if (!res.ok) {
        return { ok: false, message: domainErrorMessage ?? "Could not create room region." };
      }
      return { ok: true, regionId: res.output.regionId };
    },
    [commitGraphMutation],
  );

  const createDrawnBlueprintComponent = useCallback(
    async (
      floorId: EntityId,
      polygon: readonly NormalizedPoint[],
      title: string,
      spaceId: EntityId,
    ): Promise<
      | { readonly ok: true; readonly regionId: EntityId; readonly fixtureId: EntityId }
      | { readonly ok: false; readonly message: string }
    > => {
      let domainErrorMessage: string | null = null;
      const res = await commitGraphMutation(
        (g, ctx) => {
          const fixRes = createFixture(
            g,
            {
              title,
              kind: "other",
              space_id: spaceId,
            },
            ctx,
          );
          if (!fixRes.ok) {
            domainErrorMessage = formatDomainError(fixRes.error);
            return fixRes;
          }
          const regRes = createRegion(
            fixRes.value.graph,
            {
              floor_id: floorId,
              kind: "component",
              polygon,
              label: title,
              bound_entity_id: fixRes.value.entity.id,
            },
            ctx,
          );
          if (!regRes.ok) {
            domainErrorMessage = formatDomainError(regRes.error);
            return regRes;
          }
          return ok({
            graph: regRes.value.graph,
            regionId: regRes.value.region.id,
            fixtureId: fixRes.value.entity.id,
          });
        },
        () => ({
          undoLabel: `Add component ${title}`,
          refinement: {
            summary: `Added component "${title}"`,
            targetEntityId: null,
            targetEntityType: null,
            showDatePresets: false,
            showNoteAction: false,
            promotions: [],
          },
        }),
      );
      if (!res.ok) {
        return { ok: false, message: domainErrorMessage ?? "Could not create component." };
      }
      return { ok: true, regionId: res.output.regionId, fixtureId: res.output.fixtureId };
    },
    [commitGraphMutation],
  );

  const bindBlueprintRoomToSpace = useCallback(
    async (regionId: EntityId, choice: RoomBindingChoice): Promise<boolean> => {
      const region = effectiveGraphRef.current.regions.find((r) => r.id === regionId);
      const label = region?.label ?? "room";
      const res = await commitGraphMutation(
        (g, ctx) => {
          let nextGraph = g;
          let targetSpaceId: EntityId | null = null;
          const floor = nextGraph.floor_plans.find((f) => f.id === region?.floor_id);
          if (choice.mode === "bind_existing") {
            targetSpaceId = choice.space_id;
          } else if (choice.mode === "create_space") {
            const spRes = createSpace(
              nextGraph,
              {
                title: choice.title,
                ...(floor?.space_id !== undefined ? { parent_id: floor.space_id } : {}),
              },
              ctx,
            );
            if (!spRes.ok) {
              return spRes;
            }
            nextGraph = spRes.value.graph;
            targetSpaceId = spRes.value.entity.id;
          }
          return updateRegionMetadata(nextGraph, regionId, { bound_entity_id: targetSpaceId });
        },
        () => ({
          undoLabel: `Bind ${label}`,
          refinement: {
            summary: `Bound "${label}" to space`,
            targetEntityId: null,
            targetEntityType: null,
            showDatePresets: false,
            showNoteAction: false,
            promotions: [],
          },
        }),
      );
      return res.ok;
    },
    [commitGraphMutation],
  );

  const createFixtureForBlueprintRegion = useCallback(
    async (regionId: EntityId, title: string, spaceId: EntityId): Promise<boolean> => {
      const res = await commitGraphMutation(
        (g, ctx) => {
          const fixRes = createFixture(g, { title, kind: "other", space_id: spaceId }, ctx);
          if (!fixRes.ok) {
            return fixRes;
          }
          return updateRegionMetadata(fixRes.value.graph, regionId, {
            label: title,
            bound_entity_id: fixRes.value.entity.id,
          });
        },
        () => ({
          undoLabel: `Create fixture ${title}`,
          refinement: {
            summary: `Created fixture "${title}"`,
            targetEntityId: null,
            targetEntityType: null,
            showDatePresets: false,
            showNoteAction: false,
            promotions: [],
          },
        }),
      );
      return res.ok;
    },
    [commitGraphMutation],
  );

  const moveBlueprintFixtureToSpace = useCallback(
    async (fixtureId: EntityId, spaceId: EntityId): Promise<boolean> => {
      const fixtureTitle =
        getOwnRecordValue(effectiveGraphRef.current.fixtures, fixtureId)?.title ?? fixtureId;
      const spaceTitle =
        getOwnRecordValue(effectiveGraphRef.current.spaces, spaceId)?.title ?? spaceId;
      const res = await commitGraphMutation(
        (g, ctx) => moveFixtureToSpace(g, fixtureId, spaceId, ctx),
        () => ({
          undoLabel: `Move ${fixtureTitle} to ${spaceTitle}`,
          refinement: {
            summary: `Moved "${fixtureTitle}" to ${spaceTitle}`,
            targetEntityId: null,
            targetEntityType: null,
            showDatePresets: false,
            showNoteAction: false,
            promotions: [],
          },
        }),
      );
      return res.ok;
    },
    [commitGraphMutation],
  );

  const applyBlueprintMapLink = useCallback(
    async (
      input: Parameters<typeof applyMapLink>[1],
      summaryOverride?: string,
    ): Promise<
      | { readonly ok: true; readonly createdDeliverableId?: EntityId }
      | { readonly ok: false; readonly message: string }
    > => {
      let domainErrorMessage: string | null = null;
      const res = await commitGraphMutation(
        (g, ctx) => {
          const applied = applyMapLink(g, input, ctx);
          if (!applied.ok) {
            domainErrorMessage = formatDomainError(applied.error);
          }
          return applied;
        },
        () => ({
          undoLabel: "Link on map",
          refinement: {
            summary: summaryOverride ?? "Linked on map",
            targetEntityId: null,
            targetEntityType: null,
            showDatePresets: false,
            showNoteAction: false,
            promotions: [],
          },
        }),
      );
      if (!res.ok) {
        return { ok: false, message: domainErrorMessage ?? "Could not link item on map." };
      }
      return {
        ok: true,
        ...(res.output.created_deliverable_id !== undefined
          ? { createdDeliverableId: res.output.created_deliverable_id }
          : {}),
      };
    },
    [commitGraphMutation],
  );

  const addBlueprintWorkOnFixture = useCallback(
    async (input: {
      readonly fixture_id: EntityId;
      readonly task_title: string;
      readonly deliverable_id?: EntityId;
      readonly new_deliverable_title?: string;
    }): Promise<
      | {
          readonly ok: true;
          readonly taskId: EntityId;
          readonly deliverableId: EntityId;
          readonly createdDeliverable: boolean;
        }
      | { readonly ok: false; readonly message: string }
    > => {
      const fixtureTitle =
        getOwnRecordValue(effectiveGraphRef.current.fixtures, input.fixture_id)?.title ?? "fixture";
      let domainErrorMessage: string | null = null;
      const res = await commitGraphMutation(
        (g, ctx) => {
          const added = addWorkOnFixture(g, input, ctx);
          if (!added.ok) {
            domainErrorMessage = formatDomainError(added.error);
          }
          return added;
        },
        (output) => ({
          undoLabel: `Add work on ${fixtureTitle}`,
          refinement: {
            summary: output.created_deliverable
              ? `Added "${input.task_title.trim()}" on ${fixtureTitle}`
              : `Added "${input.task_title.trim()}" to ${fixtureTitle}`,
            targetEntityId: output.task_id,
            targetEntityType: "task",
            showDatePresets: false,
            showNoteAction: false,
            promotions: [],
          },
        }),
      );
      if (!res.ok) {
        return { ok: false, message: domainErrorMessage ?? "Could not add work on fixture." };
      }
      return {
        ok: true,
        taskId: res.output.task_id,
        deliverableId: res.output.deliverable_id,
        createdDeliverable: res.output.created_deliverable,
      };
    },
    [commitGraphMutation],
  );

  return {
    putBlueprintMedia,
    addBlueprintFloor,
    replaceBlueprintFloorMedia,
    applyBlueprintDetection,
    renameBlueprintFloor,
    reorderBlueprintFloors,
    deleteBlueprintFloor,
    confirmBlueprintRegion,
    rejectBlueprintRegion,
    keepBlueprintRegion,
    acceptAllBlueprintReview,
    updateBlueprintRegionGeometry,
    updateBlueprintRegionMeta,
    deleteBlueprintRegion,
    createDrawnBlueprintRoom,
    createDrawnBlueprintComponent,
    bindBlueprintRoomToSpace,
    createFixtureForBlueprintRegion,
    moveBlueprintFixtureToSpace,
    applyBlueprintMapLink,
    addBlueprintWorkOnFixture,
  };
}

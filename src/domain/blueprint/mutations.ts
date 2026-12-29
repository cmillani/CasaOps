import { validateNormalizedPolygon } from "../blueprintGeometry";
import { getOwnRecordValue } from "../graph";
import {
  addFulfills,
  addTargets,
  createDeliverable,
  createFixture,
  createTask,
  updateFixture,
} from "../mutations";
import { err, ok, type Result } from "../result";
import { validateEntityId } from "../snapshot";
import { validateIsoTimestamp } from "../temporal";
import type {
  CasaOpsGraph,
  DomainError,
  EntityId,
  FixtureKind,
  FloorPlan,
  GraphMutationOutput,
  MediaMimeType,
  MediaRef,
  MutationContext,
  NormalizedPoint,
  Region,
  RegionKind,
} from "../types";
import { resolveFixtureSpace } from "./queries";

export const ASPECT_RATIO_REVIEW_THRESHOLD = 0.02;

const VALID_MEDIA_MIMES: ReadonlySet<MediaMimeType> = new Set<MediaMimeType>([
  "image/png",
  "image/jpeg",
  "image/webp",
]);

const SHA256_HEX_REGEX = /^[0-9a-f]{64}$/;

export function validateMediaRef(media: MediaRef): Result<MediaRef, DomainError> {
  const idCheck = validateEntityId(media.id);
  if (!idCheck.ok) {
    return err({ code: "INVALID_ENTITY_ID", message: idCheck.error.message });
  }
  if (typeof media.sha256 !== "string" || !SHA256_HEX_REGEX.test(media.sha256)) {
    return err({
      code: "INVALID_FIELD",
      message: "Media sha256 must be a 64-character lowercase hex string.",
    });
  }
  if (!VALID_MEDIA_MIMES.has(media.mime)) {
    return err({ code: "INVALID_FIELD", message: `Unsupported media MIME type "${media.mime}".` });
  }
  if (!Number.isSafeInteger(media.width) || media.width <= 0) {
    return err({ code: "INVALID_FIELD", message: "Media width must be a positive integer." });
  }
  if (!Number.isSafeInteger(media.height) || media.height <= 0) {
    return err({ code: "INVALID_FIELD", message: "Media height must be a positive integer." });
  }
  if (!Number.isSafeInteger(media.byte_size) || media.byte_size <= 0) {
    return err({ code: "INVALID_FIELD", message: "Media byte_size must be a positive integer." });
  }
  if (media.remote !== undefined) {
    if (media.remote.provider !== "firebase_storage") {
      return err({
        code: "INVALID_FIELD",
        message: 'Media remote provider must be "firebase_storage".',
      });
    }
    if (typeof media.remote.path !== "string" || media.remote.path.trim().length === 0) {
      return err({
        code: "INVALID_FIELD",
        message: "Media remote path must be a non-empty string.",
      });
    }
  }
  return ok(media);
}

function resolveBlueprintId(
  explicitId: EntityId | undefined,
  existingIds: ReadonlySet<EntityId>,
  ctx: MutationContext,
  entityLabel: string,
): Result<EntityId, DomainError> {
  let id: EntityId;
  if (explicitId !== undefined) {
    id = explicitId;
  } else {
    if (ctx.nextId === undefined) {
      return err({
        code: "MISSING_ID_GENERATOR",
        message: `Cannot allocate ${entityLabel} ID because MutationContext.nextId is not provided.`,
      });
    }
    id = ctx.nextId();
  }

  const check = validateEntityId(id);
  if (!check.ok) {
    return err({ code: "INVALID_ENTITY_ID", message: check.error.message });
  }
  if (existingIds.has(id)) {
    return err({
      code: "DUPLICATE_ENTITY_ID",
      message: `${entityLabel} ID "${id}" already exists.`,
      entity_id: id,
    });
  }
  return ok(id);
}

export function addFloorPlan(
  graph: CasaOpsGraph,
  input: {
    readonly id?: EntityId;
    readonly label: string;
    readonly order?: number;
    readonly space_id?: EntityId;
    readonly media: MediaRef;
  },
  ctx: MutationContext,
): Result<{ readonly graph: CasaOpsGraph; readonly floor_plan: FloorPlan }, DomainError> {
  const trimmedLabel = input.label.trim();
  if (trimmedLabel.length === 0) {
    return err({ code: "INVALID_FIELD", message: "Floor plan label cannot be empty." });
  }

  const mediaRes = validateMediaRef(input.media);
  if (!mediaRes.ok) {
    return mediaRes;
  }

  if (
    input.space_id !== undefined &&
    getOwnRecordValue(graph.spaces, input.space_id) === undefined
  ) {
    return err({
      code: "ENTITY_NOT_FOUND",
      message: `Space "${input.space_id}" does not exist.`,
      entity_id: input.space_id,
    });
  }

  let order: number;
  if (input.order !== undefined) {
    if (!Number.isSafeInteger(input.order) || input.order < 0) {
      return err({
        code: "INVALID_FIELD",
        message: "Floor plan order must be a non-negative integer.",
      });
    }
    if (graph.floor_plans.some((f) => f.order === input.order)) {
      return err({
        code: "INVALID_FIELD",
        message: `Floor plan order ${input.order} is already in use.`,
      });
    }
    order = input.order;
  } else {
    order =
      graph.floor_plans.length === 0 ? 0 : Math.max(...graph.floor_plans.map((f) => f.order)) + 1;
  }

  const existingIds = new Set<EntityId>(graph.floor_plans.map((f) => f.id));
  const idRes = resolveBlueprintId(input.id, existingIds, ctx, "Floor plan");
  if (!idRes.ok) {
    return idRes;
  }

  const floorPlan: FloorPlan = {
    id: idRes.value,
    label: trimmedLabel,
    order,
    ...(input.space_id !== undefined ? { space_id: input.space_id } : {}),
    media: input.media,
  };

  return ok({
    graph: {
      ...graph,
      floor_plans: [...graph.floor_plans, floorPlan],
    },
    floor_plan: floorPlan,
  });
}

export function renameFloorPlan(
  graph: CasaOpsGraph,
  floorId: EntityId,
  label: string,
): Result<GraphMutationOutput, DomainError> {
  const trimmedLabel = label.trim();
  if (trimmedLabel.length === 0) {
    return err({ code: "INVALID_FIELD", message: "Floor plan label cannot be empty." });
  }

  if (!graph.floor_plans.some((f) => f.id === floorId)) {
    return err({
      code: "FLOOR_PLAN_NOT_FOUND",
      message: `Floor plan "${floorId}" does not exist.`,
      entity_id: floorId,
    });
  }

  return ok({
    graph: {
      ...graph,
      floor_plans: graph.floor_plans.map((f) =>
        f.id === floorId ? { ...f, label: trimmedLabel } : f,
      ),
    },
  });
}

export function reorderFloorPlans(
  graph: CasaOpsGraph,
  orderedFloorIds: readonly EntityId[],
): Result<GraphMutationOutput, DomainError> {
  if (orderedFloorIds.length !== graph.floor_plans.length) {
    return err({
      code: "INVALID_FIELD",
      message: "orderedFloorIds must contain every existing floor plan ID exactly once.",
    });
  }

  const byId = new Map<EntityId, FloorPlan>(graph.floor_plans.map((f) => [f.id, f]));
  const seen = new Set<EntityId>();
  const reordered: FloorPlan[] = [];

  for (const [index, id] of orderedFloorIds.entries()) {
    const floor = byId.get(id);
    if (floor === undefined) {
      return err({
        code: "FLOOR_PLAN_NOT_FOUND",
        message: `Floor plan "${id}" does not exist.`,
        entity_id: id,
      });
    }
    if (seen.has(id)) {
      return err({
        code: "INVALID_FIELD",
        message: `Duplicate floor plan ID "${id}" in orderedFloorIds.`,
        entity_id: id,
      });
    }
    seen.add(id);
    reordered.push({ ...floor, order: index });
  }

  return ok({
    graph: {
      ...graph,
      floor_plans: reordered,
    },
  });
}

export function deleteFloorPlan(
  graph: CasaOpsGraph,
  floorId: EntityId,
): Result<{ readonly graph: CasaOpsGraph; readonly removed_media_id: EntityId }, DomainError> {
  const floor = graph.floor_plans.find((f) => f.id === floorId);
  if (floor === undefined) {
    return err({
      code: "FLOOR_PLAN_NOT_FOUND",
      message: `Floor plan "${floorId}" does not exist.`,
      entity_id: floorId,
    });
  }

  return ok({
    graph: {
      ...graph,
      floor_plans: graph.floor_plans.filter((f) => f.id !== floorId),
      regions: graph.regions.filter((r) => r.floor_id !== floorId),
    },
    removed_media_id: floor.media.id,
  });
}

export function replaceFloorPlanMedia(
  graph: CasaOpsGraph,
  floorId: EntityId,
  nextMedia: MediaRef,
  ctx: MutationContext,
): Result<
  {
    readonly graph: CasaOpsGraph;
    readonly flagged_for_review: boolean;
    readonly flagged_region_count: number;
    readonly previous_media: MediaRef;
    readonly previous_needs_review_by_region: Readonly<Record<EntityId, true | undefined>>;
  },
  DomainError
> {
  const floor = graph.floor_plans.find((f) => f.id === floorId);
  if (floor === undefined) {
    return err({
      code: "FLOOR_PLAN_NOT_FOUND",
      message: `Floor plan "${floorId}" does not exist.`,
      entity_id: floorId,
    });
  }

  const mediaRes = validateMediaRef(nextMedia);
  if (!mediaRes.ok) {
    return mediaRes;
  }

  const tsRes = validateIsoTimestamp(ctx.now);
  if (!tsRes.ok) {
    return err({
      code: "INVALID_TIMESTAMP",
      message: `Invalid timestamp "${ctx.now}".`,
    });
  }

  const previousMedia = floor.media;
  const previousNeedsReviewByRegion: Record<EntityId, true | undefined> = {};
  for (const region of graph.regions) {
    if (region.floor_id === floorId) {
      previousNeedsReviewByRegion[region.id] = region.needs_review;
    }
  }

  // §5.4: Same image re-uploaded (identical sha256) -> no graph mutation, nothing flagged
  if (nextMedia.sha256.trim().toLowerCase() === previousMedia.sha256.trim().toLowerCase()) {
    return ok({
      graph,
      flagged_for_review: false,
      flagged_region_count: 0,
      previous_media: previousMedia,
      previous_needs_review_by_region: previousNeedsReviewByRegion,
    });
  }

  const oldRatio = previousMedia.width / previousMedia.height;
  const newRatio = nextMedia.width / nextMedia.height;
  const ratioDelta = Math.abs(newRatio - oldRatio) / oldRatio;
  const flaggedForReview = ratioDelta > ASPECT_RATIO_REVIEW_THRESHOLD + 1e-12;

  let flaggedRegionCount = 0;
  const nextRegions = flaggedForReview
    ? graph.regions.map((region) => {
        if (region.floor_id !== floorId) {
          return region;
        }
        flaggedRegionCount += 1;
        return { ...region, needs_review: true as const };
      })
    : graph.regions;

  const nextFloors = graph.floor_plans.map((f) =>
    f.id === floorId
      ? {
          ...f,
          media: nextMedia,
          replaced_at: ctx.now,
        }
      : f,
  );

  return ok({
    graph: {
      ...graph,
      floor_plans: nextFloors,
      regions: nextRegions,
    },
    flagged_for_review: flaggedForReview,
    flagged_region_count: flaggedRegionCount,
    previous_media: previousMedia,
    previous_needs_review_by_region: previousNeedsReviewByRegion,
  });
}

function validateRegionBinding(
  graph: CasaOpsGraph,
  floorId: EntityId,
  kind: RegionKind,
  boundEntityId: EntityId,
  ignoreRegionId?: EntityId,
): DomainError | null {
  if (kind === "room") {
    if (getOwnRecordValue(graph.spaces, boundEntityId) === undefined) {
      return {
        code: "ENTITY_NOT_FOUND",
        message: `Space "${boundEntityId}" does not exist.`,
        entity_id: boundEntityId,
      };
    }
    const duplicate = graph.regions.some(
      (r) =>
        r.id !== ignoreRegionId &&
        r.floor_id === floorId &&
        r.kind === "room" &&
        r.bound_entity_id === boundEntityId,
    );
    if (duplicate) {
      return {
        code: "DUPLICATE_SPACE_REGION_BINDING",
        message: `Space "${boundEntityId}" is already bound to another room region on floor "${floorId}".`,
        entity_id: boundEntityId,
      };
    }
    return null;
  }

  if (getOwnRecordValue(graph.fixtures, boundEntityId) === undefined) {
    return {
      code: "ENTITY_NOT_FOUND",
      message: `Fixture "${boundEntityId}" does not exist.`,
      entity_id: boundEntityId,
    };
  }
  const duplicate = graph.regions.some(
    (r) => r.id !== ignoreRegionId && r.kind === "component" && r.bound_entity_id === boundEntityId,
  );
  if (duplicate) {
    return {
      code: "DUPLICATE_FIXTURE_REGION_BINDING",
      message: `Fixture "${boundEntityId}" is already bound to another component region.`,
      entity_id: boundEntityId,
    };
  }
  return null;
}

export function createRegion(
  graph: CasaOpsGraph,
  input: {
    readonly id?: EntityId;
    readonly floor_id: EntityId;
    readonly kind: RegionKind;
    readonly polygon: readonly NormalizedPoint[];
    readonly label: string;
    readonly bound_entity_id?: EntityId;
  },
  ctx: MutationContext,
): Result<{ readonly graph: CasaOpsGraph; readonly region: Region }, DomainError> {
  if (!graph.floor_plans.some((f) => f.id === input.floor_id)) {
    return err({
      code: "FLOOR_PLAN_NOT_FOUND",
      message: `Floor plan "${input.floor_id}" does not exist.`,
      entity_id: input.floor_id,
    });
  }

  const trimmedLabel = input.label.trim();
  if (trimmedLabel.length === 0) {
    return err({ code: "INVALID_FIELD", message: "Region label cannot be empty." });
  }

  const polyRes = validateNormalizedPolygon(input.polygon, "polygon");
  if (!polyRes.ok) {
    return err({
      code: "INVALID_POLYGON",
      message: polyRes.error.map((issue) => issue.message).join(" "),
    });
  }

  if (input.bound_entity_id !== undefined) {
    const bindErr = validateRegionBinding(graph, input.floor_id, input.kind, input.bound_entity_id);
    if (bindErr !== null) {
      return err(bindErr);
    }
  }

  const existingIds = new Set<EntityId>(graph.regions.map((r) => r.id));
  const idRes = resolveBlueprintId(input.id, existingIds, ctx, "Region");
  if (!idRes.ok) {
    return idRes;
  }

  const region: Region = {
    id: idRes.value,
    floor_id: input.floor_id,
    kind: input.kind,
    polygon: polyRes.value,
    label: trimmedLabel,
    status: "confirmed",
    ...(input.bound_entity_id !== undefined ? { bound_entity_id: input.bound_entity_id } : {}),
  };

  return ok({
    graph: {
      ...graph,
      regions: [...graph.regions, region],
    },
    region,
  });
}

function stripNeedsReview(region: Region): Region {
  const { needs_review: _removed, ...rest } = region;
  return rest;
}

export function updateRegionGeometry(
  graph: CasaOpsGraph,
  regionId: EntityId,
  polygon: readonly NormalizedPoint[],
): Result<GraphMutationOutput, DomainError> {
  if (!graph.regions.some((r) => r.id === regionId)) {
    return err({
      code: "REGION_NOT_FOUND",
      message: `Region "${regionId}" does not exist.`,
      entity_id: regionId,
    });
  }

  const polyRes = validateNormalizedPolygon(polygon, "polygon");
  if (!polyRes.ok) {
    return err({
      code: "INVALID_POLYGON",
      message: polyRes.error.map((issue) => issue.message).join(" "),
    });
  }

  return ok({
    graph: {
      ...graph,
      regions: graph.regions.map((region) =>
        region.id === regionId ? { ...stripNeedsReview(region), polygon: polyRes.value } : region,
      ),
    },
  });
}

export function updateRegionMetadata(
  graph: CasaOpsGraph,
  regionId: EntityId,
  patch: {
    readonly label?: string;
    readonly kind?: RegionKind;
    readonly bound_entity_id?: EntityId | null;
  },
): Result<GraphMutationOutput, DomainError> {
  const region = graph.regions.find((r) => r.id === regionId);
  if (region === undefined) {
    return err({
      code: "REGION_NOT_FOUND",
      message: `Region "${regionId}" does not exist.`,
      entity_id: regionId,
    });
  }

  let nextLabel = region.label;
  if (patch.label !== undefined) {
    const trimmed = patch.label.trim();
    if (trimmed.length === 0) {
      return err({ code: "INVALID_FIELD", message: "Region label cannot be empty." });
    }
    nextLabel = trimmed;
  }

  const nextKind = patch.kind ?? region.kind;
  let nextBoundEntityId: EntityId | undefined;
  if (patch.bound_entity_id === null) {
    nextBoundEntityId = undefined;
  } else if (patch.bound_entity_id !== undefined) {
    nextBoundEntityId = patch.bound_entity_id;
  } else if (patch.kind !== undefined && patch.kind !== region.kind) {
    // Switching between room and component clears incompatible binding unless re-specified
    nextBoundEntityId = undefined;
  } else {
    nextBoundEntityId = region.bound_entity_id;
  }

  if (nextBoundEntityId !== undefined) {
    const bindErr = validateRegionBinding(
      graph,
      region.floor_id,
      nextKind,
      nextBoundEntityId,
      region.id,
    );
    if (bindErr !== null) {
      return err(bindErr);
    }
  }

  return ok({
    graph: {
      ...graph,
      regions: graph.regions.map((r) => {
        if (r.id !== regionId) {
          return r;
        }
        const { bound_entity_id: _prevBound, ...withoutBound } = r;
        return {
          ...withoutBound,
          label: nextLabel,
          kind: nextKind,
          ...(nextBoundEntityId !== undefined ? { bound_entity_id: nextBoundEntityId } : {}),
        };
      }),
    },
  });
}

export function deleteRegion(
  graph: CasaOpsGraph,
  regionId: EntityId,
): Result<GraphMutationOutput, DomainError> {
  if (!graph.regions.some((r) => r.id === regionId)) {
    return err({
      code: "REGION_NOT_FOUND",
      message: `Region "${regionId}" does not exist.`,
      entity_id: regionId,
    });
  }

  return ok({
    graph: {
      ...graph,
      regions: graph.regions.filter((r) => r.id !== regionId),
    },
  });
}

export function confirmRegion(
  graph: CasaOpsGraph,
  regionId: EntityId,
  options: { readonly space_id?: EntityId; readonly fixture_kind?: FixtureKind } | undefined,
  ctx: MutationContext,
): Result<{ readonly graph: CasaOpsGraph; readonly created_fixture_id?: EntityId }, DomainError> {
  const region = graph.regions.find((r) => r.id === regionId);
  if (region === undefined) {
    return err({
      code: "REGION_NOT_FOUND",
      message: `Region "${regionId}" does not exist.`,
      entity_id: regionId,
    });
  }

  if (region.status === "confirmed") {
    return ok({ graph });
  }

  if (region.kind === "room") {
    const nextBoundSpaceId = options?.space_id ?? region.bound_entity_id;
    if (nextBoundSpaceId !== undefined) {
      const bindErr = validateRegionBinding(
        graph,
        region.floor_id,
        "room",
        nextBoundSpaceId,
        region.id,
      );
      if (bindErr !== null) {
        return err(bindErr);
      }
    }

    return ok({
      graph: {
        ...graph,
        regions: graph.regions.map((r) => {
          if (r.id !== regionId) return r;
          const cleaned = stripNeedsReview(r);
          return {
            ...cleaned,
            status: "confirmed",
            ...(nextBoundSpaceId !== undefined ? { bound_entity_id: nextBoundSpaceId } : {}),
          };
        }),
      },
    });
  }

  // Component region
  if (
    region.bound_entity_id !== undefined &&
    getOwnRecordValue(graph.fixtures, region.bound_entity_id) !== undefined
  ) {
    const bindErr = validateRegionBinding(
      graph,
      region.floor_id,
      "component",
      region.bound_entity_id,
      region.id,
    );
    if (bindErr !== null) {
      return err(bindErr);
    }
    return ok({
      graph: {
        ...graph,
        regions: graph.regions.map((r) =>
          r.id === regionId ? { ...stripNeedsReview(r), status: "confirmed" } : r,
        ),
      },
    });
  }

  let targetSpaceId: EntityId;
  if (options?.space_id !== undefined) {
    if (getOwnRecordValue(graph.spaces, options.space_id) === undefined) {
      return err({
        code: "ENTITY_NOT_FOUND",
        message: `Space "${options.space_id}" does not exist.`,
        entity_id: options.space_id,
      });
    }
    targetSpaceId = options.space_id;
  } else {
    const resolved = resolveFixtureSpace(graph, region);
    if ("needs_space" in resolved) {
      return err({
        code: "INVALID_FIELD",
        message: `Component region "${region.label}" needs a Space before it can be confirmed.`,
        entity_id: region.id,
      });
    }
    targetSpaceId = resolved.space_id;
  }

  const fixtureRes = createFixture(
    graph,
    {
      title: region.label,
      kind: options?.fixture_kind ?? "other",
      space_id: targetSpaceId,
    },
    ctx,
  );
  if (!fixtureRes.ok) {
    return fixtureRes;
  }

  const createdFixtureId = fixtureRes.value.entity.id;
  return ok({
    graph: {
      ...fixtureRes.value.graph,
      regions: fixtureRes.value.graph.regions.map((r) =>
        r.id === regionId
          ? { ...stripNeedsReview(r), status: "confirmed", bound_entity_id: createdFixtureId }
          : r,
      ),
    },
    created_fixture_id: createdFixtureId,
  });
}

export function rejectSuggestedRegion(
  graph: CasaOpsGraph,
  regionId: EntityId,
): Result<GraphMutationOutput, DomainError> {
  const region = graph.regions.find((r) => r.id === regionId);
  if (region === undefined) {
    return err({
      code: "REGION_NOT_FOUND",
      message: `Region "${regionId}" does not exist.`,
      entity_id: regionId,
    });
  }
  if (region.status !== "suggested") {
    return err({
      code: "INVALID_STATUS_TRANSITION",
      message: `Region "${regionId}" is not suggested and cannot be rejected.`,
      entity_id: regionId,
    });
  }

  return ok({
    graph: {
      ...graph,
      regions: graph.regions.filter((r) => r.id !== regionId),
    },
  });
}

export function keepReviewedRegion(
  graph: CasaOpsGraph,
  regionId: EntityId,
): Result<GraphMutationOutput, DomainError> {
  if (!graph.regions.some((r) => r.id === regionId)) {
    return err({
      code: "REGION_NOT_FOUND",
      message: `Region "${regionId}" does not exist.`,
      entity_id: regionId,
    });
  }

  return ok({
    graph: {
      ...graph,
      regions: graph.regions.map((r) => (r.id === regionId ? stripNeedsReview(r) : r)),
    },
  });
}

export function acceptAllReviewRegions(
  graph: CasaOpsGraph,
  floorId: EntityId | undefined,
  ctx: MutationContext,
): Result<
  {
    readonly graph: CasaOpsGraph;
    readonly confirmed_count: number;
    readonly kept_count: number;
    readonly skipped_needs_space_region_ids: readonly EntityId[];
  },
  DomainError
> {
  if (floorId !== undefined && !graph.floor_plans.some((f) => f.id === floorId)) {
    return err({
      code: "FLOOR_PLAN_NOT_FOUND",
      message: `Floor plan "${floorId}" does not exist.`,
      entity_id: floorId,
    });
  }

  const scopedRegions = graph.regions.filter(
    (r) => floorId === undefined || r.floor_id === floorId,
  );
  let nextGraph = graph;
  let confirmedCount = 0;
  let keptCount = 0;
  const skippedNeedsSpace: EntityId[] = [];

  // 1. Keep all confirmed needs_review regions
  for (const region of scopedRegions) {
    if (region.status === "confirmed" && region.needs_review === true) {
      const keepRes = keepReviewedRegion(nextGraph, region.id);
      if (!keepRes.ok) return keepRes;
      nextGraph = keepRes.value.graph;
      keptCount += 1;
    }
  }

  // 2. Confirm suggested room regions first so components can resolve against them
  for (const region of scopedRegions) {
    if (region.status === "suggested" && region.kind === "room") {
      const confirmRes = confirmRegion(nextGraph, region.id, undefined, ctx);
      if (!confirmRes.ok) return confirmRes;
      nextGraph = confirmRes.value.graph;
      confirmedCount += 1;
    }
  }

  // 3. Confirm suggested component regions; skip & report those resolving to needs_space
  for (const region of scopedRegions) {
    if (region.status === "suggested" && region.kind === "component") {
      const currentRegion = nextGraph.regions.find((r) => r.id === region.id);
      if (currentRegion === undefined) continue;

      const hasExistingFixture =
        currentRegion.bound_entity_id !== undefined &&
        getOwnRecordValue(nextGraph.fixtures, currentRegion.bound_entity_id) !== undefined;

      if (!hasExistingFixture) {
        const resolved = resolveFixtureSpace(nextGraph, currentRegion);
        if ("needs_space" in resolved) {
          skippedNeedsSpace.push(region.id);
          continue;
        }
        const confirmRes = confirmRegion(
          nextGraph,
          region.id,
          { space_id: resolved.space_id },
          ctx,
        );
        if (!confirmRes.ok) return confirmRes;
        nextGraph = confirmRes.value.graph;
        confirmedCount += 1;
      } else {
        const confirmRes = confirmRegion(nextGraph, region.id, undefined, ctx);
        if (!confirmRes.ok) return confirmRes;
        nextGraph = confirmRes.value.graph;
        confirmedCount += 1;
      }
    }
  }

  return ok({
    graph: nextGraph,
    confirmed_count: confirmedCount,
    kept_count: keptCount,
    skipped_needs_space_region_ids: skippedNeedsSpace,
  });
}

export function moveFixtureToSpace(
  graph: CasaOpsGraph,
  fixtureId: EntityId,
  spaceId: EntityId,
  ctx: MutationContext,
): Result<GraphMutationOutput, DomainError> {
  const res = updateFixture(graph, fixtureId, { space_id: spaceId }, ctx);
  if (!res.ok) {
    return res;
  }
  return ok({ graph: res.value.graph });
}

export function addWorkOnFixture(
  graph: CasaOpsGraph,
  input: {
    readonly fixture_id: EntityId;
    readonly task_title: string;
    readonly deliverable_id?: EntityId;
    readonly new_deliverable_title?: string;
  },
  ctx: MutationContext,
): Result<
  {
    readonly graph: CasaOpsGraph;
    readonly task_id: EntityId;
    readonly deliverable_id: EntityId;
    readonly created_deliverable: boolean;
  },
  DomainError
> {
  if (getOwnRecordValue(graph.fixtures, input.fixture_id) === undefined) {
    return err({
      code: "ENTITY_NOT_FOUND",
      message: `Fixture "${input.fixture_id}" does not exist.`,
      entity_id: input.fixture_id,
    });
  }

  const trimmedTaskTitle = input.task_title.trim();
  if (trimmedTaskTitle.length === 0) {
    return err({ code: "INVALID_FIELD", message: "Task title cannot be empty." });
  }

  let nextGraph = graph;
  let deliverableId: EntityId;
  let createdDeliverable = false;

  if (input.deliverable_id !== undefined) {
    const existing = getOwnRecordValue(nextGraph.deliverables, input.deliverable_id);
    if (existing === undefined) {
      return err({
        code: "ENTITY_NOT_FOUND",
        message: `Deliverable "${input.deliverable_id}" does not exist.`,
        entity_id: input.deliverable_id,
      });
    }
    deliverableId = existing.id;
    const alreadyTargets = nextGraph.edges.targets.some(
      (e) => e.deliverable_id === deliverableId && e.fixture_id === input.fixture_id,
    );
    if (!alreadyTargets) {
      const targetRes = addTargets(nextGraph, deliverableId, input.fixture_id);
      if (!targetRes.ok) return targetRes;
      nextGraph = targetRes.value.graph;
    }
  } else {
    const deliverableTitle = (input.new_deliverable_title ?? trimmedTaskTitle).trim();
    if (deliverableTitle.length === 0) {
      return err({ code: "INVALID_FIELD", message: "Deliverable title cannot be empty." });
    }
    const createDelivRes = createDeliverable(nextGraph, { title: deliverableTitle }, ctx);
    if (!createDelivRes.ok) return createDelivRes;
    nextGraph = createDelivRes.value.graph;
    deliverableId = createDelivRes.value.entity.id;
    createdDeliverable = true;

    const targetRes = addTargets(nextGraph, deliverableId, input.fixture_id);
    if (!targetRes.ok) return targetRes;
    nextGraph = targetRes.value.graph;
  }

  const createTaskRes = createTask(nextGraph, { title: trimmedTaskTitle }, ctx);
  if (!createTaskRes.ok) return createTaskRes;
  nextGraph = createTaskRes.value.graph;
  const taskId = createTaskRes.value.entity.id;

  const fulfillsRes = addFulfills(nextGraph, taskId, deliverableId);
  if (!fulfillsRes.ok) return fulfillsRes;
  nextGraph = fulfillsRes.value.graph;

  return ok({
    graph: nextGraph,
    task_id: taskId,
    deliverable_id: deliverableId,
    created_deliverable: createdDeliverable,
  });
}

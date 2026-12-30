import {
  pointInPolygon,
  polygonArea,
  polygonBoundingBox,
  polygonCentroid,
  polygonSignedArea,
} from "../blueprintGeometry";
import { compareIds, compareStringsDeterministic, getOwnRecordValue, rankPriority } from "../graph";
import type {
  CasaOpsGraph,
  DerivedGraphState,
  EntityId,
  Fixture,
  NormalizedPoint,
  Priority,
  Region,
} from "../types";

const EPS = 1e-12;

export interface RegionRollup {
  readonly open: number;
  readonly actionable: number;
  readonly blocked: number;
  readonly waiting: number;
  readonly deferred: number;
  readonly highest_priority?: Priority;
  readonly recurring_total: number;
  readonly recurring_due_count: number;
  readonly recurring_overdue_count: number;
}

export type ResolveFixtureSpaceResult =
  { readonly space_id: EntityId } | { readonly needs_space: true };

export interface FixtureRoomMismatchWarning {
  readonly code: "FIXTURE_ROOM_MISMATCH";
  readonly fixture_id: EntityId;
  readonly region_id: EntityId;
  readonly current_space_id: EntityId;
  readonly expected_space_id: EntityId;
  readonly message: string;
}

type Triangle = readonly [NormalizedPoint, NormalizedPoint, NormalizedPoint];

function cross(a: NormalizedPoint, b: NormalizedPoint, c: NormalizedPoint): number {
  return (b[0] - a[0]) * (c[1] - a[1]) - (b[1] - a[1]) * (c[0] - a[0]);
}

function pointsClose(a: NormalizedPoint, b: NormalizedPoint): boolean {
  return Math.abs(a[0] - b[0]) <= EPS && Math.abs(a[1] - b[1]) <= EPS;
}

function pointInCcwTriangle(
  p: NormalizedPoint,
  a: NormalizedPoint,
  b: NormalizedPoint,
  c: NormalizedPoint,
): boolean {
  return cross(a, b, p) >= -EPS && cross(b, c, p) >= -EPS && cross(c, a, p) >= -EPS;
}

function toCcwWithoutCollinear(polygon: readonly NormalizedPoint[]): NormalizedPoint[] {
  const signed = polygonSignedArea(polygon);
  if (Math.abs(signed) <= EPS) {
    return [];
  }
  const ordered: NormalizedPoint[] = signed > 0 ? [...polygon] : [...polygon].reverse();

  // Remove strictly collinear vertices along straight edges so ear clipping never stalls
  let changed = true;
  let verts = ordered;
  while (changed && verts.length > 3) {
    changed = false;
    const nextVerts: NormalizedPoint[] = [];
    const n = verts.length;
    for (let i = 0; i < n; i += 1) {
      const prev = verts[(i - 1 + n) % n];
      const curr = verts[i];
      const next = verts[(i + 1) % n];
      if (prev === undefined || curr === undefined || next === undefined) {
        continue;
      }
      if (Math.abs(cross(prev, curr, next)) <= EPS) {
        changed = true;
        continue;
      }
      nextVerts.push(curr);
    }
    verts = nextVerts;
  }

  return verts;
}

function triangulateEarClipping(polygon: readonly NormalizedPoint[]): Triangle[] {
  const verts = toCcwWithoutCollinear(polygon);
  if (verts.length < 3) {
    return [];
  }

  const triangles: Triangle[] = [];
  let guard = verts.length * verts.length + 10;

  while (verts.length > 3 && guard > 0) {
    guard -= 1;
    let clipped = false;
    const n = verts.length;

    for (let i = 0; i < n; i += 1) {
      const prev = verts[(i - 1 + n) % n];
      const curr = verts[i];
      const next = verts[(i + 1) % n];
      if (prev === undefined || curr === undefined || next === undefined) {
        continue;
      }

      // Ear must be strictly convex in CCW winding
      if (cross(prev, curr, next) <= EPS) {
        continue;
      }

      let containsOther = false;
      for (let j = 0; j < n; j += 1) {
        if (j === (i - 1 + n) % n || j === i || j === (i + 1) % n) {
          continue;
        }
        const p = verts[j];
        if (p === undefined) {
          continue;
        }
        if (pointsClose(p, prev) || pointsClose(p, curr) || pointsClose(p, next)) {
          continue;
        }
        if (pointInCcwTriangle(p, prev, curr, next)) {
          containsOther = true;
          break;
        }
      }

      if (!containsOther) {
        triangles.push([prev, curr, next]);
        verts.splice(i, 1);
        clipped = true;
        break;
      }
    }

    if (!clipped) {
      // Numerical fallback: clip the most convex remaining corner to prevent infinite loop
      let bestIdx = -1;
      let bestCross = -Infinity;
      for (let i = 0; i < n; i += 1) {
        const prev = verts[(i - 1 + n) % n];
        const curr = verts[i];
        const next = verts[(i + 1) % n];
        if (prev === undefined || curr === undefined || next === undefined) {
          continue;
        }
        const c = cross(prev, curr, next);
        if (c > bestCross) {
          bestCross = c;
          bestIdx = i;
        }
      }
      if (bestIdx === -1 || bestCross <= EPS) {
        break;
      }
      const prev = verts[(bestIdx - 1 + n) % n];
      const curr = verts[bestIdx];
      const next = verts[(bestIdx + 1) % n];
      if (prev !== undefined && curr !== undefined && next !== undefined) {
        triangles.push([prev, curr, next]);
      }
      verts.splice(bestIdx, 1);
    }
  }

  if (verts.length === 3) {
    const [a, b, c] = verts;
    if (a !== undefined && b !== undefined && c !== undefined && cross(a, b, c) > EPS) {
      triangles.push([a, b, c]);
    }
  }

  return triangles;
}

function intersectSegmentWithLine(
  s: NormalizedPoint,
  e: NormalizedPoint,
  edgeStart: NormalizedPoint,
  edgeEnd: NormalizedPoint,
): NormalizedPoint {
  const ds = cross(edgeStart, edgeEnd, s);
  const de = cross(edgeStart, edgeEnd, e);
  const denom = ds - de;
  if (Math.abs(denom) <= EPS) {
    return e;
  }
  const t = ds / denom;
  return [s[0] + t * (e[0] - s[0]), s[1] + t * (e[1] - s[1])];
}

function clipPolygonByCcwTriangle(
  subject: readonly NormalizedPoint[],
  clipTri: Triangle,
): NormalizedPoint[] {
  let output: NormalizedPoint[] = [...subject];
  const edges: readonly [NormalizedPoint, NormalizedPoint][] = [
    [clipTri[0], clipTri[1]],
    [clipTri[1], clipTri[2]],
    [clipTri[2], clipTri[0]],
  ];

  for (const [edgeStart, edgeEnd] of edges) {
    if (output.length === 0) {
      return [];
    }
    const input = output;
    output = [];
    let s = input[input.length - 1];
    for (const e of input) {
      if (s === undefined) {
        s = e;
        continue;
      }
      const eInside = cross(edgeStart, edgeEnd, e) >= -EPS;
      const sInside = cross(edgeStart, edgeEnd, s) >= -EPS;

      if (eInside) {
        if (!sInside) {
          output.push(intersectSegmentWithLine(s, e, edgeStart, edgeEnd));
        }
        output.push(e);
      } else if (sInside) {
        output.push(intersectSegmentWithLine(s, e, edgeStart, edgeEnd));
      }
      s = e;
    }
  }

  return output;
}

function boxesOverlap(a: readonly NormalizedPoint[], b: readonly NormalizedPoint[]): boolean {
  const ba = polygonBoundingBox(a);
  const bb = polygonBoundingBox(b);
  return (
    ba.max_x > bb.min_x + EPS &&
    bb.max_x > ba.min_x + EPS &&
    ba.max_y > bb.min_y + EPS &&
    bb.max_y > ba.min_y + EPS
  );
}

/**
 * Exact overlap area of two simple polygons (including concave shapes) via
 * ear-clipping triangulation and Sutherland-Hodgman triangle intersection.
 */
export function polygonOverlapArea(
  polyA: readonly NormalizedPoint[],
  polyB: readonly NormalizedPoint[],
): number {
  if (polyA.length < 3 || polyB.length < 3) {
    return 0;
  }
  if (!boxesOverlap(polyA, polyB)) {
    return 0;
  }

  const trisA = triangulateEarClipping(polyA);
  const trisB = triangulateEarClipping(polyB);
  if (trisA.length === 0 || trisB.length === 0) {
    return 0;
  }

  let totalArea = 0;
  for (const triA of trisA) {
    for (const triB of trisB) {
      if (!boxesOverlap(triA, triB)) {
        continue;
      }
      const clipped = clipPolygonByCcwTriangle(triA, triB);
      if (clipped.length >= 3) {
        totalArea += polygonArea(clipped);
      }
    }
  }

  return totalArea <= EPS ? 0 : totalArea;
}

function pickHigherPriority(current: Priority | undefined, next: Priority): Priority {
  if (current === undefined) {
    return next;
  }
  return rankPriority(next) < rankPriority(current) ? next : current;
}

export function getRegionRollup(
  graph: CasaOpsGraph,
  derived: DerivedGraphState,
  regionId: EntityId,
): RegionRollup {
  const empty: RegionRollup = {
    open: 0,
    actionable: 0,
    blocked: 0,
    waiting: 0,
    deferred: 0,
    recurring_total: 0,
    recurring_due_count: 0,
    recurring_overdue_count: 0,
  };
  const region = graph.regions.find((r) => r.id === regionId);
  if (
    region === undefined ||
    region.status === "suggested" ||
    region.bound_entity_id === undefined
  ) {
    return empty;
  }
  const deliverableIds = new Set<EntityId>();
  const taskIds = new Set<EntityId>();
  if (region.kind === "room") {
    const spaceId = region.bound_entity_id;
    if (getOwnRecordValue(graph.spaces, spaceId) === undefined) {
      return empty;
    }
    for (const edge of graph.edges.in_space) {
      if (edge.space_id !== spaceId) {
        continue;
      }
      if (getOwnRecordValue(graph.deliverables, edge.entity_id) !== undefined) {
        deliverableIds.add(edge.entity_id);
      } else if (getOwnRecordValue(graph.tasks, edge.entity_id) !== undefined) {
        taskIds.add(edge.entity_id);
      }
    }
    const spaceFixtureIds = new Set<EntityId>();
    for (const fixture of Object.values(graph.fixtures)) {
      if (fixture.space_id === spaceId) {
        spaceFixtureIds.add(fixture.id);
      }
    }
    for (const edge of graph.edges.targets) {
      if (
        spaceFixtureIds.has(edge.fixture_id) &&
        getOwnRecordValue(graph.deliverables, edge.entity_id) !== undefined
      ) {
        deliverableIds.add(edge.entity_id);
      }
    }
    for (const edge of graph.edges.fulfills) {
      if (
        deliverableIds.has(edge.deliverable_id) &&
        getOwnRecordValue(graph.tasks, edge.task_id) !== undefined
      ) {
        taskIds.add(edge.task_id);
      }
    }
  } else {
    const fixtureId = region.bound_entity_id;
    if (getOwnRecordValue(graph.fixtures, fixtureId) === undefined) {
      return empty;
    }
    for (const edge of graph.edges.targets) {
      if (
        edge.fixture_id === fixtureId &&
        getOwnRecordValue(graph.deliverables, edge.entity_id) !== undefined
      ) {
        deliverableIds.add(edge.entity_id);
      }
    }
    for (const edge of graph.edges.fulfills) {
      if (
        deliverableIds.has(edge.deliverable_id) &&
        getOwnRecordValue(graph.tasks, edge.task_id) !== undefined
      ) {
        taskIds.add(edge.task_id);
      }
    }
  }

  const actionableSet = new Set<EntityId>(derived.queues.actionable_now);
  const waitingSet = new Set<EntityId>(derived.queues.waiting_on_third_parties);

  let open = 0;
  let actionable = 0;
  let blocked = 0;
  let waiting = 0;
  let deferred = 0;
  let highestPriority: Priority | undefined;

  for (const id of deliverableIds) {
    const deliverable = getOwnRecordValue(graph.deliverables, id);
    if (
      deliverable === undefined ||
      deliverable.status === "done" ||
      deliverable.status === "canceled"
    ) {
      continue;
    }
    const state = getOwnRecordValue(derived.deliverables, id);
    const isDeferred = deliverable.status === "deferred" || state?.is_effectively_deferred === true;
    if (isDeferred) {
      deferred += 1;
      continue;
    }
    open += 1;
    highestPriority = pickHigherPriority(
      highestPriority,
      state?.effective_priority ?? deliverable.priority,
    );
    if (state?.is_blocked === true) {
      blocked += 1;
    }
    if (actionableSet.has(id)) {
      actionable += 1;
    }
    if (waitingSet.has(id)) {
      waiting += 1;
    }
  }

  for (const id of taskIds) {
    const task = getOwnRecordValue(graph.tasks, id);
    if (task === undefined || task.status === "done" || task.status === "canceled") {
      continue;
    }
    const state = getOwnRecordValue(derived.tasks, id);
    const isDeferred = task.status === "deferred" || state?.is_effectively_deferred === true;
    if (isDeferred) {
      deferred += 1;
      continue;
    }
    open += 1;
    highestPriority = pickHigherPriority(
      highestPriority,
      state?.effective_priority ?? task.priority,
    );
    if (state?.is_blocked === true) {
      blocked += 1;
    }
    if (actionableSet.has(id)) {
      actionable += 1;
    }
    if (waitingSet.has(id)) {
      waiting += 1;
    }
  }

  const baseRollup: RegionRollup = { ...empty, open, actionable, blocked, waiting, deferred };
  return highestPriority === undefined
    ? baseRollup
    : { ...baseRollup, highest_priority: highestPriority };
}

export function getEntityRegions(graph: CasaOpsGraph, entityId: EntityId): readonly Region[] {
  const isDeliverable = getOwnRecordValue(graph.deliverables, entityId) !== undefined;
  const isTask = getOwnRecordValue(graph.tasks, entityId) !== undefined;
  if (!isDeliverable && !isTask) {
    return [];
  }

  const spaceIds = new Set<EntityId>();
  const fixtureIds = new Set<EntityId>();

  if (isDeliverable) {
    for (const edge of graph.edges.in_space) {
      if (edge.entity_id === entityId) {
        spaceIds.add(edge.space_id);
      }
    }
    for (const edge of graph.edges.targets) {
      if (edge.entity_id === entityId) {
        fixtureIds.add(edge.fixture_id);
      }
    }
  } else {
    for (const edge of graph.edges.in_space) {
      if (edge.entity_id === entityId) {
        spaceIds.add(edge.space_id);
      }
    }
    const fulfilledDeliverables = new Set<EntityId>();
    for (const edge of graph.edges.fulfills) {
      if (
        edge.task_id === entityId &&
        getOwnRecordValue(graph.deliverables, edge.deliverable_id) !== undefined
      ) {
        fulfilledDeliverables.add(edge.deliverable_id);
      }
    }
    if (fulfilledDeliverables.size > 0) {
      for (const edge of graph.edges.in_space) {
        if (fulfilledDeliverables.has(edge.entity_id)) {
          spaceIds.add(edge.space_id);
        }
      }
      for (const edge of graph.edges.targets) {
        if (fulfilledDeliverables.has(edge.entity_id)) {
          fixtureIds.add(edge.fixture_id);
        }
      }
    }
  }

  if (spaceIds.size === 0 && fixtureIds.size === 0) {
    return [];
  }

  const matched: Region[] = [];
  for (const region of graph.regions) {
    if (region.status !== "confirmed" || region.bound_entity_id === undefined) {
      continue;
    }
    if (region.kind === "room" && spaceIds.has(region.bound_entity_id)) {
      matched.push(region);
    } else if (region.kind === "component" && fixtureIds.has(region.bound_entity_id)) {
      matched.push(region);
    }
  }

  return matched;
}

export function getUnmappedOpenItems(
  graph: CasaOpsGraph,
  derived: DerivedGraphState,
): readonly {
  readonly id: EntityId;
  readonly type: "task" | "deliverable";
  readonly effective_priority: Priority;
  readonly title: string;
}[] {
  const items: {
    readonly id: EntityId;
    readonly type: "task" | "deliverable";
    readonly effective_priority: Priority;
    readonly title: string;
  }[] = [];

  for (const deliverable of Object.values(graph.deliverables)) {
    if (
      deliverable.status === "done" ||
      deliverable.status === "canceled" ||
      deliverable.status === "deferred"
    ) {
      continue;
    }
    const state = getOwnRecordValue(derived.deliverables, deliverable.id);
    if (state?.is_effectively_deferred === true) {
      continue;
    }
    if (getEntityRegions(graph, deliverable.id).length === 0) {
      items.push({
        id: deliverable.id,
        type: "deliverable",
        effective_priority: state?.effective_priority ?? deliverable.priority,
        title: deliverable.title,
      });
    }
  }

  for (const task of Object.values(graph.tasks)) {
    if (task.status === "done" || task.status === "canceled" || task.status === "deferred") {
      continue;
    }
    const state = getOwnRecordValue(derived.tasks, task.id);
    if (state?.is_effectively_deferred === true) {
      continue;
    }
    if (getEntityRegions(graph, task.id).length === 0) {
      items.push({
        id: task.id,
        type: "task",
        effective_priority: state?.effective_priority ?? task.priority,
        title: task.title,
      });
    }
  }

  items.sort((a, b) => {
    const pDiff = rankPriority(a.effective_priority) - rankPriority(b.effective_priority);
    if (pDiff !== 0) return pDiff;
    const titleCi = compareStringsDeterministic(a.title.toLowerCase(), b.title.toLowerCase());
    if (titleCi !== 0) return titleCi;
    const titleExact = compareStringsDeterministic(a.title, b.title);
    if (titleExact !== 0) return titleExact;
    return compareIds(a.id, b.id);
  });

  return items;
}

function getBoundRoomRegionsOnFloor(
  graph: CasaOpsGraph,
  floorId: EntityId,
): readonly (Region & { readonly bound_entity_id: EntityId })[] {
  const rooms: (Region & { readonly bound_entity_id: EntityId })[] = [];
  for (const region of graph.regions) {
    if (
      region.floor_id === floorId &&
      region.kind === "room" &&
      region.bound_entity_id !== undefined &&
      getOwnRecordValue(graph.spaces, region.bound_entity_id) !== undefined
    ) {
      rooms.push({ ...region, bound_entity_id: region.bound_entity_id });
    }
  }
  return rooms;
}

/**
 * Returns the smallest-area room region containing the given point (deterministic ID tie-break).
 */
export function findSmallestContainingRoomRegion<T extends Pick<Region, "id" | "polygon">>(
  rooms: readonly T[],
  point: NormalizedPoint,
): T | undefined {
  let bestRoom: T | undefined;
  let bestArea = Number.POSITIVE_INFINITY;

  for (const room of rooms) {
    if (!pointInPolygon(point, room.polygon)) {
      continue;
    }
    const area = polygonArea(room.polygon);
    if (
      bestRoom === undefined ||
      area < bestArea - EPS ||
      (Math.abs(area - bestArea) <= EPS && compareIds(room.id, bestRoom.id) < 0)
    ) {
      bestRoom = room;
      bestArea = area;
    }
  }

  return bestRoom;
}

function findSmallestContainingRoom(
  rooms: readonly (Region & { readonly bound_entity_id: EntityId })[],
  centroid: NormalizedPoint,
): (Region & { readonly bound_entity_id: EntityId }) | undefined {
  return findSmallestContainingRoomRegion(rooms, centroid);
}

export function resolveFixtureSpace(
  graph: CasaOpsGraph,
  componentRegion: Pick<Region, "floor_id" | "polygon">,
): ResolveFixtureSpaceResult {
  const boundRooms = getBoundRoomRegionsOnFloor(graph, componentRegion.floor_id);

  // 1. Bound room region (same floor) containing the polygon centroid (ties: smallest area)
  const centroid = polygonCentroid(componentRegion.polygon);
  const containingRoom = findSmallestContainingRoom(boundRooms, centroid);
  if (containingRoom !== undefined) {
    return { space_id: containingRoom.bound_entity_id };
  }

  // 2. Bound room region with the largest polygon overlap (> 0)
  let bestOverlapRoom: (Region & { readonly bound_entity_id: EntityId }) | undefined;
  let bestOverlap = 0;
  let bestOverlapRoomArea = Number.POSITIVE_INFINITY;

  for (const room of boundRooms) {
    const overlap = polygonOverlapArea(componentRegion.polygon, room.polygon);
    if (overlap <= 0) {
      continue;
    }
    const roomArea = polygonArea(room.polygon);
    if (
      bestOverlapRoom === undefined ||
      overlap > bestOverlap + EPS ||
      (Math.abs(overlap - bestOverlap) <= EPS &&
        (roomArea < bestOverlapRoomArea - EPS ||
          (Math.abs(roomArea - bestOverlapRoomArea) <= EPS &&
            compareIds(room.id, bestOverlapRoom.id) < 0)))
    ) {
      bestOverlapRoom = room;
      bestOverlap = overlap;
      bestOverlapRoomArea = roomArea;
    }
  }

  if (bestOverlapRoom !== undefined) {
    return { space_id: bestOverlapRoom.bound_entity_id };
  }

  // 3. FloorPlan umbrella space_id when set
  const floor = graph.floor_plans.find((f) => f.id === componentRegion.floor_id);
  if (
    floor?.space_id !== undefined &&
    getOwnRecordValue(graph.spaces, floor.space_id) !== undefined
  ) {
    return { space_id: floor.space_id };
  }

  // 4. Otherwise needs_space
  return { needs_space: true };
}

export function getFloorUnroomedFixtures(
  graph: CasaOpsGraph,
  floorId: EntityId,
): readonly Fixture[] {
  const boundRooms = getBoundRoomRegionsOnFloor(graph, floorId);
  const seen = new Set<EntityId>();
  const unroomed: Fixture[] = [];

  for (const region of graph.regions) {
    if (
      region.floor_id !== floorId ||
      region.kind !== "component" ||
      region.bound_entity_id === undefined
    ) {
      continue;
    }
    const fixture = getOwnRecordValue(graph.fixtures, region.bound_entity_id);
    if (fixture === undefined || seen.has(fixture.id)) {
      continue;
    }

    const centroid = polygonCentroid(region.polygon);
    const inRoom =
      findSmallestContainingRoom(boundRooms, centroid) !== undefined ||
      boundRooms.some((room) => polygonOverlapArea(region.polygon, room.polygon) > 0);

    if (!inRoom) {
      seen.add(fixture.id);
      unroomed.push(fixture);
    }
  }

  unroomed.sort((a, b) => {
    const titleDiff = compareStringsDeterministic(a.title.toLowerCase(), b.title.toLowerCase());
    if (titleDiff !== 0) return titleDiff;
    return compareIds(a.id, b.id);
  });

  return unroomed;
}

export function getFixtureRoomMismatchWarnings(
  graph: CasaOpsGraph,
): readonly FixtureRoomMismatchWarning[] {
  const warnings: FixtureRoomMismatchWarning[] = [];
  const roomsByFloor = new Map<
    EntityId,
    readonly (Region & { readonly bound_entity_id: EntityId })[]
  >();

  for (const region of graph.regions) {
    if (region.kind !== "component" || region.bound_entity_id === undefined) {
      continue;
    }
    const fixture = getOwnRecordValue(graph.fixtures, region.bound_entity_id);
    if (fixture === undefined) {
      continue;
    }

    let boundRooms = roomsByFloor.get(region.floor_id);
    if (boundRooms === undefined) {
      boundRooms = getBoundRoomRegionsOnFloor(graph, region.floor_id);
      roomsByFloor.set(region.floor_id, boundRooms);
    }

    const centroid = polygonCentroid(region.polygon);
    const containingRoom = findSmallestContainingRoom(boundRooms, centroid);
    if (containingRoom === undefined) {
      continue;
    }

    const expectedSpaceId = containingRoom.bound_entity_id;
    if (fixture.space_id !== expectedSpaceId) {
      const currentSpaceTitle =
        getOwnRecordValue(graph.spaces, fixture.space_id)?.title ?? fixture.space_id;
      const expectedSpaceTitle =
        getOwnRecordValue(graph.spaces, expectedSpaceId)?.title ?? expectedSpaceId;
      warnings.push({
        code: "FIXTURE_ROOM_MISMATCH",
        fixture_id: fixture.id,
        region_id: region.id,
        current_space_id: fixture.space_id,
        expected_space_id: expectedSpaceId,
        message: `Fixture "${fixture.title}" is assigned to "${currentSpaceTitle}" but its region "${region.label}" sits inside "${expectedSpaceTitle}".`,
      });
    }
  }

  return warnings;
}

export function referencedMediaIds(graph: CasaOpsGraph): ReadonlySet<EntityId> {
  const ids = new Set<EntityId>();
  for (const floor of graph.floor_plans) {
    ids.add(floor.media.id);
  }
  return ids;
}

export function sortRegionsReadingOrder(regions: readonly Region[]): readonly Region[] {
  const entries = regions.map((region) => ({
    region,
    centroid: polygonCentroid(region.polygon),
  }));

  entries.sort((a, b) => {
    const yDiff = a.centroid[1] - b.centroid[1];
    if (Math.abs(yDiff) > EPS) return yDiff;
    const xDiff = a.centroid[0] - b.centroid[0];
    if (Math.abs(xDiff) > EPS) return xDiff;
    return compareIds(a.region.id, b.region.id);
  });

  return entries.map((entry) => entry.region);
}

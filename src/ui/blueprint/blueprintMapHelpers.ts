import { useEffect, useState } from "react";
import {
  type CasaOpsGraph,
  compareIds,
  compareStringsDeterministic,
  type EntityId,
  type FloorPlan,
  getEntityRegions,
  getEntityType,
} from "../../domain";
import type { BlueprintFocusSelection, BlueprintLayerVisibility } from "./BlueprintCanvas";

const LAYERS_STORAGE_KEY = "casaops.ui.blueprint.layers.v1";
const LEGEND_DISMISSED_STORAGE_KEY = "casaops.ui.blueprint.legendDismissed.v1";

const DEFAULT_LAYERS: BlueprintLayerVisibility = {
  rooms: true,
  components: true,
  priorityTint: true,
  openWorkBadges: true,
};

export type FloorDialogState =
  | { readonly kind: "rename"; readonly floor: FloorPlan }
  | { readonly kind: "reorder"; readonly orderedIds: readonly EntityId[] }
  | { readonly kind: "delete"; readonly floor: FloorPlan }
  | null;

export type ExistingLinkPickerState =
  | { readonly kind: "room"; readonly spaceId: EntityId }
  | { readonly kind: "fixture"; readonly fixtureId: EntityId }
  | null;

export interface ExistingLinkCandidate {
  readonly id: EntityId;
  readonly title: string;
  readonly kindLabel: string;
}

export interface BlueprintRouteResolution {
  readonly activeFloor: FloorPlan | undefined;
  readonly focus: BlueprintFocusSelection;
  readonly invalidRoute: boolean;
  readonly floorMismatchNormalized: boolean;
}

export function loadPersistedLayers(): BlueprintLayerVisibility {
  if (typeof window === "undefined") {
    return DEFAULT_LAYERS;
  }
  try {
    const raw = window.localStorage.getItem(LAYERS_STORAGE_KEY);
    if (raw === null) return DEFAULT_LAYERS;
    const parsed: unknown = JSON.parse(raw);
    if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
      return DEFAULT_LAYERS;
    }
    const obj = parsed as Record<string, unknown>;
    return {
      rooms: typeof obj.rooms === "boolean" ? obj.rooms : true,
      components: typeof obj.components === "boolean" ? obj.components : true,
      priorityTint: typeof obj.priorityTint === "boolean" ? obj.priorityTint : true,
      openWorkBadges: typeof obj.openWorkBadges === "boolean" ? obj.openWorkBadges : true,
    };
  } catch {
    return DEFAULT_LAYERS;
  }
}

export function savePersistedLayers(layers: BlueprintLayerVisibility): void {
  if (typeof window === "undefined") return;
  try {
    window.localStorage.setItem(LAYERS_STORAGE_KEY, JSON.stringify(layers));
  } catch {
    // Ignore storage quota errors
  }
}

export function loadInitialLegendOpen(): boolean {
  if (typeof window === "undefined") {
    return true;
  }
  try {
    return window.localStorage.getItem(LEGEND_DISMISSED_STORAGE_KEY) !== "1";
  } catch {
    return true;
  }
}

export function markLegendDismissed(): void {
  if (typeof window === "undefined") return;
  try {
    window.localStorage.setItem(LEGEND_DISMISSED_STORAGE_KEY, "1");
  } catch {
    // Ignore storage errors
  }
}

export function usePrefersReducedMotion(): boolean {
  const [reduced, setReduced] = useState<boolean>(() => {
    if (typeof window === "undefined" || typeof window.matchMedia !== "function") {
      return false;
    }
    return window.matchMedia("(prefers-reduced-motion: reduce)").matches;
  });

  useEffect(() => {
    if (typeof window === "undefined" || typeof window.matchMedia !== "function") {
      return;
    }
    const mq = window.matchMedia("(prefers-reduced-motion: reduce)");
    setReduced(mq.matches);
    const handler = (event: MediaQueryListEvent) => setReduced(event.matches);
    if (typeof mq.addEventListener === "function") {
      mq.addEventListener("change", handler);
      return () => mq.removeEventListener("change", handler);
    }
    return undefined;
  }, []);

  return reduced;
}

export function resolveBlueprintMapRoute(
  graph: CasaOpsGraph,
  sortedFloors: readonly FloorPlan[],
  requestedFloorId: EntityId | null,
  requestedFocusId: EntityId | null,
): BlueprintRouteResolution {
  let invalidRoute = false;
  let floorMismatchNormalized = false;

  let resolvedFloor: FloorPlan | undefined =
    requestedFloorId !== null
      ? sortedFloors.find((f) => f.id === requestedFloorId)
      : sortedFloors[0];

  if (requestedFloorId !== null && resolvedFloor === undefined) {
    invalidRoute = true;
    resolvedFloor = sortedFloors[0];
  }

  let resolvedFocus: BlueprintFocusSelection = { kind: "none" };
  if (requestedFocusId !== null) {
    const regionMatch = graph.regions.find((r) => r.id === requestedFocusId);
    if (regionMatch !== undefined) {
      if (resolvedFloor === undefined || regionMatch.floor_id !== resolvedFloor.id) {
        const matchedFloor = sortedFloors.find((f) => f.id === regionMatch.floor_id);
        if (matchedFloor !== undefined) {
          if (requestedFloorId !== null) {
            floorMismatchNormalized = true;
          }
          resolvedFloor = matchedFloor;
        }
      }
      resolvedFocus =
        regionMatch.kind === "room"
          ? { kind: "room", regionId: regionMatch.id }
          : { kind: "component", regionId: regionMatch.id };
    } else {
      const entityType = getEntityType(graph, requestedFocusId);
      if (entityType === "space") {
        const roomRegion =
          graph.regions.find(
            (r) =>
              r.kind === "room" &&
              r.status === "confirmed" &&
              r.bound_entity_id === requestedFocusId &&
              (resolvedFloor === undefined || r.floor_id === resolvedFloor.id),
          ) ??
          graph.regions.find(
            (r) =>
              r.kind === "room" &&
              r.status === "confirmed" &&
              r.bound_entity_id === requestedFocusId,
          );
        if (roomRegion !== undefined) {
          if (resolvedFloor === undefined || roomRegion.floor_id !== resolvedFloor.id) {
            const matchedFloor = sortedFloors.find((f) => f.id === roomRegion.floor_id);
            if (matchedFloor !== undefined) {
              if (requestedFloorId !== null) {
                floorMismatchNormalized = true;
              }
              resolvedFloor = matchedFloor;
            }
          }
          resolvedFocus = { kind: "room", regionId: roomRegion.id };
        } else {
          invalidRoute = true;
        }
      } else if (entityType === "fixture") {
        const compRegion = graph.regions.find(
          (r) =>
            r.kind === "component" &&
            r.status === "confirmed" &&
            r.bound_entity_id === requestedFocusId,
        );
        if (compRegion !== undefined) {
          if (resolvedFloor === undefined || compRegion.floor_id !== resolvedFloor.id) {
            const matchedFloor = sortedFloors.find((f) => f.id === compRegion.floor_id);
            if (matchedFloor !== undefined) {
              if (requestedFloorId !== null) {
                floorMismatchNormalized = true;
              }
              resolvedFloor = matchedFloor;
            }
          }
          resolvedFocus = { kind: "component", regionId: compRegion.id };
        } else {
          invalidRoute = true;
        }
      } else if (entityType === "task" || entityType === "deliverable") {
        const mapped = getEntityRegions(graph, requestedFocusId);
        if (mapped.length > 0) {
          if (
            resolvedFloor !== undefined &&
            !mapped.some((r) => r.floor_id === resolvedFloor?.id)
          ) {
            const firstMapped = mapped[0];
            if (firstMapped !== undefined) {
              const matchedFloor = sortedFloors.find((f) => f.id === firstMapped.floor_id);
              if (matchedFloor !== undefined) {
                if (requestedFloorId !== null) {
                  floorMismatchNormalized = true;
                }
                resolvedFloor = matchedFloor;
              }
            }
          }
          const activeFloorId = resolvedFloor?.id;
          resolvedFocus = {
            kind: "item",
            entityId: requestedFocusId,
            highlightedRegionIds: mapped
              .filter((r) => r.floor_id === activeFloorId)
              .map((r) => r.id),
          };
        } else {
          invalidRoute = true;
        }
      } else {
        invalidRoute = true;
      }
    }
  }

  return {
    activeFloor: resolvedFloor,
    focus: resolvedFocus,
    invalidRoute,
    floorMismatchNormalized,
  };
}

export function getExistingLinkCandidates(
  graph: CasaOpsGraph,
  existingLinkPicker: ExistingLinkPickerState,
  searchQuery: string,
): readonly ExistingLinkCandidate[] {
  if (existingLinkPicker === null) {
    return [];
  }
  const query = searchQuery.trim().toLowerCase();
  const candidates: ExistingLinkCandidate[] = [];

  if (existingLinkPicker.kind === "room") {
    const alreadyLinked = new Set<EntityId>(
      graph.edges.in_space
        .filter((e) => e.space_id === existingLinkPicker.spaceId)
        .map((e) => e.entity_id),
    );
    for (const deliv of Object.values(graph.deliverables)) {
      if (deliv.status === "done" || deliv.status === "canceled" || alreadyLinked.has(deliv.id)) {
        continue;
      }
      if (query === "" || deliv.title.toLowerCase().includes(query)) {
        candidates.push({ id: deliv.id, title: deliv.title, kindLabel: "Deliverable" });
      }
    }
    for (const task of Object.values(graph.tasks)) {
      if (task.status === "done" || task.status === "canceled" || alreadyLinked.has(task.id)) {
        continue;
      }
      if (query === "" || task.title.toLowerCase().includes(query)) {
        candidates.push({ id: task.id, title: task.title, kindLabel: "Task" });
      }
    }
  } else {
    const alreadyLinked = new Set<EntityId>(
      graph.edges.targets
        .filter((e) => e.fixture_id === existingLinkPicker.fixtureId)
        .map((e) => e.deliverable_id),
    );
    for (const deliv of Object.values(graph.deliverables)) {
      if (deliv.status === "done" || deliv.status === "canceled" || alreadyLinked.has(deliv.id)) {
        continue;
      }
      if (query === "" || deliv.title.toLowerCase().includes(query)) {
        candidates.push({ id: deliv.id, title: deliv.title, kindLabel: "Deliverable" });
      }
    }
  }

  candidates.sort((a, b) => {
    const cmp = compareStringsDeterministic(a.title.toLowerCase(), b.title.toLowerCase());
    return cmp !== 0 ? cmp : compareIds(a.id, b.id);
  });
  return candidates;
}

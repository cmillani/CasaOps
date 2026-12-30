export const EXPLORE_LAST_PERSPECTIVE_STORAGE_KEY = "casaops.ui.explore.lastPerspective.v1";
export const SPACE_VIEW_MODE_STORAGE_KEY = "casaops.ui.explore.spaceViewMode.v1";

export type ExplorePerspective =
  "spaces" | "gates" | "deliverables" | "tasks" | "bundles" | "contacts";
export type SpaceViewMode = "list" | "map";
export type GraphViewMode = "canvas" | "lineage";

export function isExplorePerspective(value: string): value is ExplorePerspective {
  return (
    value === "spaces" ||
    value === "gates" ||
    value === "deliverables" ||
    value === "tasks" ||
    value === "bundles" ||
    value === "contacts"
  );
}

export function isSpaceViewMode(value: unknown): value is SpaceViewMode {
  return value === "list" || value === "map";
}

export function isGraphViewMode(value: unknown): value is GraphViewMode {
  return value === "canvas" || value === "lineage";
}

export function parseGraphModeParam(raw: string | null): GraphViewMode | null {
  if (raw === null) {
    return null;
  }
  const normalized = raw.trim().toLowerCase();
  if (normalized === "canvas" || normalized === "map") {
    return "canvas";
  }
  if (normalized === "lineage" || normalized === "chain") {
    return "lineage";
  }
  return null;
}

export function readLastExplorePerspective(): ExplorePerspective {
  if (typeof window === "undefined") {
    return "spaces";
  }
  try {
    const raw = window.localStorage.getItem(EXPLORE_LAST_PERSPECTIVE_STORAGE_KEY);
    if (raw !== null && isExplorePerspective(raw)) {
      return raw;
    }
  } catch {
    // Ignore storage access errors in restricted contexts
  }
  return "spaces";
}

export function writeLastExplorePerspective(perspective: ExplorePerspective): void {
  if (typeof window === "undefined") {
    return;
  }
  try {
    window.localStorage.setItem(EXPLORE_LAST_PERSPECTIVE_STORAGE_KEY, perspective);
  } catch {
    // Ignore storage quota or restricted browsing errors
  }
}

export function readSpaceViewMode(): SpaceViewMode {
  if (typeof window === "undefined") {
    return "list";
  }
  try {
    const raw = window.localStorage.getItem(SPACE_VIEW_MODE_STORAGE_KEY);
    if (raw !== null && isSpaceViewMode(raw)) {
      return raw;
    }
  } catch {
    // Ignore storage access errors in restricted contexts
  }
  return "list";
}

export function writeSpaceViewMode(mode: SpaceViewMode): void {
  if (typeof window === "undefined") {
    return;
  }
  try {
    window.localStorage.setItem(SPACE_VIEW_MODE_STORAGE_KEY, mode);
  } catch {
    // Ignore storage quota or restricted browsing errors
  }
}

export function buildSubpathSafeUrl(hash: string): string {
  return `${window.location.pathname}${window.location.search}${hash}`;
}

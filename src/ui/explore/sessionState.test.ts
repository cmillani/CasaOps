import { describe, expect, it } from "vitest";
import {
  addInSpace,
  addReferenceSpec,
  createBundle,
  createContact,
  createDeliverable,
  createEmptyGraph,
  createGate,
  createSpace,
  createTask,
} from "../../domain";
import { DEFAULT_NOW } from "../../test/domainFixtures";
import {
  buildSpaceFullPath,
  collectSpaceSubtreeIds,
  DEFAULT_EXPLORE_SESSION_STATE,
  EXPLORE_SESSION_STORAGE_KEY,
  type ExploreUiSessionState,
  getDeliverableDirectSpaceSpecs,
  loadExploreSessionState,
  pruneExploreSessionState,
  saveExploreSessionState,
  toggleCollapsedId,
} from "./sessionState";

function unwrap<T>(res: { readonly ok: true; readonly value: T } | { readonly ok: false }): T {
  if (!res.ok) {
    throw new Error("Expected ok result in test fixture");
  }
  return res.value;
}

function createMemoryWebStorage(): Storage {
  const store = new Map<string, string>();
  return {
    get length() {
      return store.size;
    },
    clear() {
      store.clear();
    },
    getItem(key: string) {
      return store.get(key) ?? null;
    },
    key(index: number) {
      return Array.from(store.keys())[index] ?? null;
    },
    removeItem(key: string) {
      store.delete(key);
    },
    setItem(key: string, value: string) {
      store.set(key, value);
    },
  };
}

describe("explore sessionState persistence & validation", () => {
  it("returns default state when storage is null, empty, invalid JSON, or throwing", () => {
    expect(loadExploreSessionState(null)).toEqual(DEFAULT_EXPLORE_SESSION_STATE);

    const storage = createMemoryWebStorage();
    expect(loadExploreSessionState(storage)).toEqual(DEFAULT_EXPLORE_SESSION_STATE);

    storage.setItem(EXPLORE_SESSION_STORAGE_KEY, "{not valid json");
    expect(loadExploreSessionState(storage)).toEqual(DEFAULT_EXPLORE_SESSION_STATE);

    storage.setItem(EXPLORE_SESSION_STORAGE_KEY, JSON.stringify(["unexpected-array"]));
    expect(loadExploreSessionState(storage)).toEqual(DEFAULT_EXPLORE_SESSION_STATE);

    const throwingStorage: Storage = {
      ...createMemoryWebStorage(),
      getItem: () => {
        throw new Error("SecurityError");
      },
      setItem: () => {
        throw new Error("QuotaExceededError");
      },
    };
    expect(loadExploreSessionState(throwingStorage)).toEqual(DEFAULT_EXPLORE_SESSION_STATE);
    expect(() =>
      saveExploreSessionState(DEFAULT_EXPLORE_SESSION_STATE, throwingStorage),
    ).not.toThrow();
    expect(() => saveExploreSessionState(DEFAULT_EXPLORE_SESSION_STATE, null)).not.toThrow();
  });

  it("saves, loads, and sanitizes malformed fields while keeping valid values", () => {
    const storage = createMemoryWebStorage();
    const validState: ExploreUiSessionState = {
      spaces: { search: "kitchen" },
      collapsedSpaceIds: ["sp_1"],
      collapsedGateIds: ["gt_1"],
      collapsedTaskIds: ["tk_1"],
      resolvedSectionExpanded: {
        gates: true,
        deliverables: false,
        tasks: true,
      },
      deliverables: {
        groupBy: "bundle",
        search: "vanity",
        spaceIds: ["sp_1"],
        bundleIds: ["bn_1"],
        statuses: ["ready", "stalled_paused"],
        priorities: ["P0", "P1"],
      },
      tasks: {
        viewMode: "tree",
        search: "measure",
        statuses: ["actionable", "waiting"],
        executionTypes: ["diy", "tbd"],
        ballInCourt: ["me"],
        spaceIds: ["sp_1"],
        bundleIds: ["bn_1"],
        contactIds: ["ct_1"],
        priorities: ["P2"],
      },
      bundles: {
        search: "glazing",
        kinds: ["vendor_quote", "work_window"],
      },
      contacts: {
        search: "alex",
        trades: ["Electrician"],
        overdueOnly: true,
        activeOnly: true,
      },
    };

    saveExploreSessionState(validState, storage);
    expect(loadExploreSessionState(storage)).toEqual(validState);

    // Malformed payload is sanitized to valid subsets & defaults
    storage.setItem(
      EXPLORE_SESSION_STORAGE_KEY,
      JSON.stringify({
        spaces: { search: 123 },
        collapsedSpaceIds: ["sp_1", "", "sp_1", 42],
        collapsedGateIds: "not-an-array",
        collapsedTaskIds: ["tk_2"],
        resolvedSectionExpanded: { gates: "yes", deliverables: true, tasks: null },
        deliverables: {
          groupBy: "invalid",
          search: "ok",
          spaceIds: ["sp_1", "  "],
          bundleIds: ["bn_1"],
          statuses: ["ready", "bogus", "ready"],
          priorities: ["P1", "P9"],
        },
        tasks: {
          viewMode: "kanban",
          search: 42,
          statuses: ["paused", "unknown"],
          executionTypes: ["vendor", "tbd", "magic"],
          ballInCourt: ["external", "none"],
          spaceIds: ["sp_1"],
          bundleIds: [],
          contactIds: ["ct_1", "ct_1"],
          priorities: ["P3"],
        },
        bundles: {
          search: "batch",
          kinds: ["purchase_batch", "bad_kind"],
        },
        contacts: {
          search: null,
          trades: ["Plumber", "", "Plumber", 99],
          overdueOnly: "true",
          activeOnly: true,
        },
      }),
    );

    expect(loadExploreSessionState(storage)).toEqual({
      spaces: { search: "" },
      collapsedSpaceIds: ["sp_1"],
      collapsedGateIds: [],
      collapsedTaskIds: ["tk_2"],
      resolvedSectionExpanded: { gates: false, deliverables: true, tasks: false },
      deliverables: {
        groupBy: "space",
        search: "ok",
        spaceIds: ["sp_1"],
        bundleIds: ["bn_1"],
        statuses: ["ready"],
        priorities: ["P1"],
      },
      tasks: {
        viewMode: "flat",
        search: "",
        statuses: ["paused"],
        executionTypes: ["vendor", "tbd"],
        ballInCourt: ["external"],
        spaceIds: ["sp_1"],
        bundleIds: [],
        contactIds: ["ct_1"],
        priorities: ["P3"],
      },
      bundles: {
        search: "batch",
        kinds: ["purchase_batch"],
      },
      contacts: {
        search: "",
        trades: ["Plumber"],
        overdueOnly: false,
        activeOnly: true,
      },
    });
  });

  it("prunes stale entity IDs across collapsed lists and filters, preserving identity when clean", () => {
    let g = createEmptyGraph();
    g = unwrap(createSpace(g, { id: "sp_keep", title: "Kitchen" }, { now: DEFAULT_NOW })).graph;
    g = unwrap(createGate(g, { id: "gt_keep", title: "Permit" }, { now: DEFAULT_NOW })).graph;
    g = unwrap(createTask(g, { id: "tk_keep", title: "Measure" }, { now: DEFAULT_NOW })).graph;
    g = unwrap(
      createBundle(
        g,
        { id: "bn_keep", title: "Glazing", kind: "vendor_quote" },
        { now: DEFAULT_NOW },
      ),
    ).graph;
    g = unwrap(createContact(g, { id: "ct_keep", name: "Sam Lee" }, { now: DEFAULT_NOW })).graph;

    const cleanState: ExploreUiSessionState = {
      ...DEFAULT_EXPLORE_SESSION_STATE,
      collapsedSpaceIds: ["sp_keep"],
      collapsedGateIds: ["gt_keep"],
      collapsedTaskIds: ["tk_keep"],
      deliverables: {
        ...DEFAULT_EXPLORE_SESSION_STATE.deliverables,
        spaceIds: ["sp_keep"],
        bundleIds: ["bn_keep"],
      },
      tasks: {
        ...DEFAULT_EXPLORE_SESSION_STATE.tasks,
        spaceIds: ["sp_keep"],
        bundleIds: ["bn_keep"],
        contactIds: ["ct_keep"],
      },
    };
    expect(pruneExploreSessionState(cleanState, g)).toBe(cleanState);

    const staleState: ExploreUiSessionState = {
      ...cleanState,
      collapsedSpaceIds: ["sp_keep", "sp_gone"],
      collapsedGateIds: ["gt_gone"],
      collapsedTaskIds: ["tk_keep", "tk_gone"],
      deliverables: {
        ...cleanState.deliverables,
        spaceIds: ["sp_gone", "sp_keep"],
        bundleIds: ["bn_gone"],
      },
      tasks: {
        ...cleanState.tasks,
        spaceIds: ["sp_gone"],
        bundleIds: ["bn_keep", "bn_gone"],
        contactIds: ["ct_gone", "ct_keep"],
      },
    };
    expect(pruneExploreSessionState(staleState, g)).toEqual({
      ...cleanState,
      collapsedSpaceIds: ["sp_keep"],
      collapsedGateIds: [],
      collapsedTaskIds: ["tk_keep"],
      deliverables: {
        ...cleanState.deliverables,
        spaceIds: ["sp_keep"],
        bundleIds: [],
      },
      tasks: {
        ...cleanState.tasks,
        spaceIds: [],
        bundleIds: ["bn_keep"],
        contactIds: ["ct_keep"],
      },
    });
  });
});

describe("explore tree & spec helper utilities", () => {
  it("builds full space paths, collects subtrees safely, and toggles collapsed IDs", () => {
    let g = createEmptyGraph();
    g = unwrap(createSpace(g, { id: "sp_floor", title: "Main Floor" }, { now: DEFAULT_NOW })).graph;
    g = unwrap(
      createSpace(
        g,
        { id: "sp_kitchen", title: "Kitchen", parent_id: "sp_floor" },
        { now: DEFAULT_NOW },
      ),
    ).graph;
    g = unwrap(
      createSpace(
        g,
        { id: "sp_pantry", title: "Pantry", parent_id: "sp_kitchen" },
        { now: DEFAULT_NOW },
      ),
    ).graph;
    g = unwrap(createSpace(g, { id: "sp_yard", title: "Backyard" }, { now: DEFAULT_NOW })).graph;

    expect(buildSpaceFullPath(g, "sp_floor")).toBe("Main Floor");
    expect(buildSpaceFullPath(g, "sp_kitchen")).toBe("Main Floor / Kitchen");
    expect(buildSpaceFullPath(g, "sp_pantry")).toBe("Main Floor / Kitchen / Pantry");
    expect(buildSpaceFullPath(g, "sp_missing")).toBe("");

    expect(Array.from(collectSpaceSubtreeIds(g, [])).sort()).toEqual([]);
    expect(Array.from(collectSpaceSubtreeIds(g, ["sp_kitchen"])).sort()).toEqual([
      "sp_kitchen",
      "sp_pantry",
    ]);
    expect(Array.from(collectSpaceSubtreeIds(g, ["sp_floor"])).sort()).toEqual([
      "sp_floor",
      "sp_kitchen",
      "sp_pantry",
    ]);

    expect(toggleCollapsedId([], "sp_floor")).toEqual(["sp_floor"]);
    expect(toggleCollapsedId(["sp_floor", "sp_yard"], "sp_floor")).toEqual(["sp_yard"]);
  });

  it("returns deterministically sorted direct space specs for a deliverable", () => {
    let g = createEmptyGraph();
    g = unwrap(createSpace(g, { id: "sp_bath", title: "Bath" }, { now: DEFAULT_NOW })).graph;
    g = unwrap(createSpace(g, { id: "sp_alcove", title: "Alcove" }, { now: DEFAULT_NOW })).graph;
    g = unwrap(
      createDeliverable(g, { id: "dl_tile", title: "Wall Tile" }, { now: DEFAULT_NOW }),
    ).graph;
    g = unwrap(addInSpace(g, "dl_tile", "sp_bath")).graph;
    g = unwrap(addInSpace(g, "dl_tile", "sp_alcove")).graph;
    g = unwrap(
      addReferenceSpec(
        g,
        { id: "spec_b2", entity_id: "sp_bath", kind: "note", label: "Width", value: "120 cm" },
        { now: DEFAULT_NOW },
      ),
    ).graph;
    g = unwrap(
      addReferenceSpec(
        g,
        { id: "spec_b1", entity_id: "sp_bath", kind: "note", label: "Height", value: "240 cm" },
        { now: DEFAULT_NOW },
      ),
    ).graph;
    g = unwrap(
      addReferenceSpec(
        g,
        {
          id: "spec_a1",
          entity_id: "sp_alcove",
          kind: "link",
          label: "Tile sample",
          value: "https://example.test/tile",
        },
        { now: DEFAULT_NOW },
      ),
    ).graph;

    const specs = getDeliverableDirectSpaceSpecs(g, "dl_tile");
    expect(specs.map((item) => `${item.spaceTitle}:${item.spec.label}`)).toEqual([
      "Alcove:Tile sample",
      "Bath:Height",
      "Bath:Width",
    ]);
    expect(getDeliverableDirectSpaceSpecs(g, "dl_missing")).toEqual([]);
  });
});

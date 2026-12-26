import { describe, expect, it } from "vitest";
import { deriveGraphState } from "../../domain";
import {
  buildTestGraph,
  DEFAULT_TODAY,
  makeBundle,
  makeContact,
  makeDeliverable,
  makeGate,
  makeSpace,
  makeTask,
} from "../../test/domainFixtures";
import {
  buildSpaceTreeOptions,
  clearBlockedFilters,
  clearDoNowFilters,
  clearWaitingFilters,
  countActiveFilters,
  DEFAULT_FOCUS_SESSION_STATE,
  FOCUS_SESSION_STORAGE_KEY,
  type FocusUiSessionState,
  filterBlockedIds,
  filterDeferredEntries,
  filterDoNowIds,
  filterPassiveWatchIds,
  filterUpcomingEntries,
  filterWaitingIds,
  loadFocusSessionState,
  pruneFocusFilters,
  saveFocusSessionState,
} from "./filters";

function createFilterTestGraph() {
  return buildTestGraph({
    spaces: [
      makeSpace("S_UPSTAIRS", { title: "Upstairs" }),
      makeSpace("S_BATH1", { title: "Bath 1", parent_id: "S_UPSTAIRS" }),
      makeSpace("S_BED1", { title: "Bedroom 1", parent_id: "S_UPSTAIRS" }),
      makeSpace("S_GARAGE", { title: "Garage" }),
    ],
    bundles: [
      makeBundle("B_GLAZING", { title: "Glazing Combo" }),
      makeBundle("B_PLUMBING", { title: "Plumbing Batch" }),
    ],
    contacts: [
      makeContact("C_GLAZIER", { name: "Glazier A" }),
      makeContact("C_REJECTED", { name: "Rejected Glazier" }),
      makeContact("C_PLUMBER", { name: "Plumber B" }),
      makeContact("C_CITY", { name: "City Permits" }),
    ],
    gates: [
      // Actionable locked leaf gate (ball_in_court: "me")
      makeGate("G_MY_GATE", {
        title: "Submit Permit Packet",
        ball_in_court: "me",
        priority: "P1",
      }),
      // Waiting external gate
      makeGate("G_EXTERNAL", {
        title: "HOA Approval",
        ball_in_court: "external",
        follow_up_date: "2026-04-14",
      }),
      // Upcoming date-only gate
      makeGate("G_DATE", {
        title: "Cure Concrete",
        ball_in_court: "none",
        unlock_date: "2026-04-25",
      }),
      // Passive watch gate
      makeGate("G_PASSIVE", {
        title: "Utility Upgrade",
        ball_in_court: "none",
      }),
    ],
    deliverables: [
      makeDeliverable("D_SHOWER", { title: "Shower Enclosure", priority: "P0" }),
      makeDeliverable("D_SINK", { title: "Vanity Sink", priority: "P2" }),
      makeDeliverable("D_DEFERRED_DEP", {
        title: "Deferred Wall",
        status: "deferred",
        priority: "P2",
      }),
      makeDeliverable("D_BLOCKED_DATE", { title: "Seal Concrete", priority: "P2" }),
      makeDeliverable("D_BLOCKED_EXT", { title: "Install Shower Glass", priority: "P1" }),
      makeDeliverable("D_BLOCKED_DEF", { title: "Paint Wall", priority: "P3" }),
      makeDeliverable("D_BLOCKED_INT", { title: "Mount Mirror", priority: "P2" }),
    ],
    tasks: [
      makeTask("T_DIY", {
        title: "Measure Shower",
        execution_type: "diy",
        priority: "P1",
        ball_in_court: "me",
      }),
      makeTask("T_TBD", {
        title: "Decide Hardware",
        execution_type: null,
        priority: "P2",
        ball_in_court: "me",
      }),
      makeTask("T_PARENT_GARAGE", {
        title: "Garage Prep",
        execution_type: "diy",
        priority: "P3",
        ball_in_court: "me",
      }),
      makeTask("T_CHILD_INHERIT_SPACE", {
        title: "Clear Shelf",
        parent_id: "T_PARENT_GARAGE",
        execution_type: "purchase",
        priority: "P2",
        ball_in_court: "me",
      }),
      makeTask("T_WAIT_EXT", {
        title: "Await Glazier Quote",
        execution_type: "outreach",
        priority: "P1",
        ball_in_court: "external",
      }),
      makeTask("T_DEFERRED_TASK", {
        title: "Deferred Garage Task",
        execution_type: "diy",
        status: "deferred",
        priority: "P2",
        ball_in_court: "me",
      }),
    ],
    edges: {
      in_space: [
        { entity_id: "D_SHOWER", space_id: "S_BATH1" },
        { entity_id: "D_SINK", space_id: "S_BATH1" },
        { entity_id: "T_PARENT_GARAGE", space_id: "S_GARAGE" },
        { entity_id: "D_BLOCKED_DATE", space_id: "S_GARAGE" },
        { entity_id: "D_BLOCKED_EXT", space_id: "S_BATH1" },
        { entity_id: "D_DEFERRED_DEP", space_id: "S_BED1" },
        { entity_id: "T_DEFERRED_TASK", space_id: "S_GARAGE" },
      ],
      in_bundle: [
        { entity_id: "D_SHOWER", bundle_id: "B_GLAZING" },
        { entity_id: "T_WAIT_EXT", bundle_id: "B_GLAZING" },
        { entity_id: "D_SINK", bundle_id: "B_PLUMBING" },
        { entity_id: "D_BLOCKED_EXT", bundle_id: "B_GLAZING" },
      ],
      has_contact: [
        { entity_id: "B_GLAZING", contact_id: "C_GLAZIER", role: "selected" },
        { entity_id: "B_GLAZING", contact_id: "C_REJECTED", role: "rejected" },
        { entity_id: "B_PLUMBING", contact_id: "C_PLUMBER", role: "candidate" },
        { entity_id: "G_EXTERNAL", contact_id: "C_CITY", role: null },
        { entity_id: "G_DATE", contact_id: "C_PLUMBER", role: null },
        { entity_id: "G_PASSIVE", contact_id: "C_CITY", role: null },
      ],
      fulfills: [{ task_id: "T_DIY", deliverable_id: "D_SHOWER" }],
      depends_on: [
        // T_DIY unlocks D_SHOWER + D_BLOCKED_INT (blast radius >= 2)
        { from_id: "D_BLOCKED_INT", to_id: "T_DIY" },
        { from_id: "D_SINK", to_id: "G_MY_GATE" },
        { from_id: "D_BLOCKED_EXT", to_id: "G_EXTERNAL" },
        { from_id: "D_BLOCKED_DATE", to_id: "G_DATE" },
        { from_id: "D_BLOCKED_DEF", to_id: "D_DEFERRED_DEP" },
        { from_id: "D_SINK", to_id: "G_PASSIVE" },
      ],
      advances: [],
    },
  });
}

function deriveOrThrow(graph: ReturnType<typeof createFilterTestGraph>) {
  const res = deriveGraphState(graph, DEFAULT_TODAY);
  if (!res.ok) {
    throw new Error(`deriveGraphState failed: ${res.error.message}`);
  }
  return res.value;
}

describe("focus filter engine", () => {
  it("counts active filters excluding sortMode and preserves sortMode on clearDoNowFilters", () => {
    const doNowState = {
      executionTypes: ["diy", "tbd"] as const,
      spaceIds: ["S_UPSTAIRS"],
      bundleIds: ["B_GLAZING"],
      contactIds: ["C_GLAZIER"],
      priorities: ["P0", "P1"] as const,
      highImpactOnly: true,
      sortMode: "most_unlocks_first" as const,
    };
    expect(countActiveFilters(doNowState)).toBe(8);

    const cleared = clearDoNowFilters(doNowState);
    expect(countActiveFilters(cleared)).toBe(0);
    expect(cleared.sortMode).toBe("most_unlocks_first");

    expect(
      countActiveFilters({
        contactIds: ["C_CITY"],
        spaceIds: [],
        bundleIds: ["B_GLAZING"],
        priorities: ["P1"],
      }),
    ).toBe(3);
    expect(countActiveFilters(clearWaitingFilters())).toBe(0);

    expect(
      countActiveFilters({
        hideDateOnlyWaits: true,
        rootBlockerCategories: ["external", "deferred"],
        spaceIds: ["S_BATH1"],
        bundleIds: [],
        contactIds: [],
        priorities: [],
      }),
    ).toBe(4);
    expect(countActiveFilters(clearBlockedFilters())).toBe(0);
  });

  it("builds deterministic depth-indented space tree options", () => {
    const graph = createFilterTestGraph();
    expect(buildSpaceTreeOptions(graph)).toEqual([
      { id: "S_GARAGE", title: "Garage", depth: 0 },
      { id: "S_UPSTAIRS", title: "Upstairs", depth: 0 },
      { id: "S_BATH1", title: "Bath 1", depth: 1 },
      { id: "S_BED1", title: "Bedroom 1", depth: 1 },
    ]);
  });

  it("filters Do Now IDs with OR within dimension, AND across dimensions, gate exclusion on executionTypes, space subtree expansion, and highImpactOnly", () => {
    const graph = createFilterTestGraph();
    const derived = deriveOrThrow(graph);
    const actionable = derived.queues.actionable_now;

    // Actionable includes T_DIY, T_TBD, T_CHILD_INHERIT_SPACE, and leaf gate G_MY_GATE
    expect(actionable).toContain("G_MY_GATE");
    expect(actionable).toContain("T_DIY");
    expect(actionable).toContain("T_TBD");
    expect(actionable).toContain("T_CHILD_INHERIT_SPACE");

    // Filtering by executionTypes excludes locked leaf Gates and matches TBD
    const execFiltered = filterDoNowIds(
      actionable,
      { ...DEFAULT_FOCUS_SESSION_STATE.doNow, executionTypes: ["diy", "tbd"] },
      graph,
      derived,
    );
    expect(execFiltered).toContain("T_DIY");
    expect(execFiltered).toContain("T_TBD");
    expect(execFiltered).not.toContain("G_MY_GATE");
    expect(execFiltered).not.toContain("T_CHILD_INHERIT_SPACE");

    // Parent space S_UPSTAIRS expands to S_BATH1 (matches T_DIY via fulfilled D_SHOWER and G_MY_GATE via dependent D_SHOWER)
    const spaceFiltered = filterDoNowIds(
      actionable,
      { ...DEFAULT_FOCUS_SESSION_STATE.doNow, spaceIds: ["S_UPSTAIRS"] },
      graph,
      derived,
    );
    expect(spaceFiltered).toContain("T_DIY");
    expect(spaceFiltered).toContain("G_MY_GATE");
    expect(spaceFiltered).not.toContain("T_CHILD_INHERIT_SPACE");

    // Task inherits parent task's IN_SPACE
    const garageFiltered = filterDoNowIds(
      actionable,
      { ...DEFAULT_FOCUS_SESSION_STATE.doNow, spaceIds: ["S_GARAGE"] },
      graph,
      derived,
    );
    expect(garageFiltered).toContain("T_CHILD_INHERIT_SPACE");
    expect(garageFiltered).not.toContain("T_DIY");

    // highImpactOnly matches blast_radius.total >= 2
    const highImpact = filterDoNowIds(
      actionable,
      { ...DEFAULT_FOCUS_SESSION_STATE.doNow, highImpactOnly: true },
      graph,
      derived,
    );
    expect(highImpact).toContain("T_DIY");
    expect(highImpact).not.toContain("T_TBD");

    // Contact filter uses task_contact_fallbacks and excludes rejected contacts
    const contactMatched = filterDoNowIds(
      actionable,
      { ...DEFAULT_FOCUS_SESSION_STATE.doNow, contactIds: ["C_GLAZIER"] },
      graph,
      derived,
    );
    expect(contactMatched).toContain("T_DIY");

    const rejectedContact = filterDoNowIds(
      actionable,
      { ...DEFAULT_FOCUS_SESSION_STATE.doNow, contactIds: ["C_REJECTED"] },
      graph,
      derived,
    );
    expect(rejectedContact).toEqual([]);
  });

  it("filters Waiting, Upcoming Dates, and Passive Watch consistently", () => {
    const graph = createFilterTestGraph();
    const derived = deriveOrThrow(graph);

    const waitingByContact = filterWaitingIds(
      derived.queues.waiting_on_third_parties,
      { ...DEFAULT_FOCUS_SESSION_STATE.waiting, contactIds: ["C_GLAZIER"] },
      graph,
      derived,
    );
    expect(waitingByContact).toEqual(["T_WAIT_EXT"]);

    const waitingByCity = filterWaitingIds(
      derived.queues.waiting_on_third_parties,
      { ...DEFAULT_FOCUS_SESSION_STATE.waiting, contactIds: ["C_CITY"] },
      graph,
      derived,
    );
    expect(waitingByCity).toEqual(["G_EXTERNAL"]);

    const upcomingBySpace = filterUpcomingEntries(
      derived.queues.upcoming_dates,
      { ...DEFAULT_FOCUS_SESSION_STATE.waiting, spaceIds: ["S_GARAGE"] },
      graph,
      derived,
    );
    expect(upcomingBySpace.map((e) => e.gate_id)).toEqual(["G_DATE"]);

    const upcomingEmpty = filterUpcomingEntries(
      derived.queues.upcoming_dates,
      { ...DEFAULT_FOCUS_SESSION_STATE.waiting, spaceIds: ["S_BATH1"] },
      graph,
      derived,
    );
    expect(upcomingEmpty).toEqual([]);

    const passiveByBundle = filterPassiveWatchIds(
      derived.queues.passive_watch,
      { ...DEFAULT_FOCUS_SESSION_STATE.waiting, bundleIds: ["B_PLUMBING"] },
      graph,
      derived,
    );
    expect(passiveByBundle).toEqual(["G_PASSIVE"]);
  });

  it("filters Blocked with hideDateOnlyWaits & rootBlockerCategories while Deferred ignores them", () => {
    const graph = createFilterTestGraph();
    const derived = deriveOrThrow(graph);

    expect(derived.queues.blocked).toContain("D_BLOCKED_DATE");
    expect(derived.queues.blocked).toContain("D_BLOCKED_EXT");
    expect(derived.queues.blocked).toContain("D_BLOCKED_DEF");
    expect(derived.queues.blocked).toContain("D_BLOCKED_INT");

    // hideDateOnlyWaits excludes D_BLOCKED_DATE
    const noDateOnly = filterBlockedIds(
      derived.queues.blocked,
      { ...DEFAULT_FOCUS_SESSION_STATE.blocked, hideDateOnlyWaits: true },
      graph,
      derived,
    );
    expect(noDateOnly).not.toContain("D_BLOCKED_DATE");
    expect(noDateOnly).toContain("D_BLOCKED_EXT");

    // rootBlockerCategories filters precisely across all 4 categories
    expect(
      filterBlockedIds(
        derived.queues.blocked,
        { ...DEFAULT_FOCUS_SESSION_STATE.blocked, rootBlockerCategories: ["date"] },
        graph,
        derived,
      ),
    ).toEqual(["D_BLOCKED_DATE"]);

    expect(
      filterBlockedIds(
        derived.queues.blocked,
        { ...DEFAULT_FOCUS_SESSION_STATE.blocked, rootBlockerCategories: ["deferred"] },
        graph,
        derived,
      ),
    ).toEqual(["D_BLOCKED_DEF"]);

    expect(
      filterBlockedIds(
        derived.queues.blocked,
        { ...DEFAULT_FOCUS_SESSION_STATE.blocked, rootBlockerCategories: ["internal"] },
        graph,
        derived,
      ),
    ).toContain("D_BLOCKED_INT");

    expect(
      filterBlockedIds(
        derived.queues.blocked,
        { ...DEFAULT_FOCUS_SESSION_STATE.blocked, rootBlockerCategories: ["external"] },
        graph,
        derived,
      ),
    ).toContain("D_BLOCKED_EXT");

    // filterDeferredEntries ignores hideDateOnlyWaits & rootBlockerCategories, but respects spaceIds
    const deferredWithBlockedOnlyFilters = filterDeferredEntries(
      derived.queues.deferred,
      {
        ...DEFAULT_FOCUS_SESSION_STATE.blocked,
        hideDateOnlyWaits: true,
        rootBlockerCategories: ["date"],
      },
      graph,
      derived,
    );
    expect(deferredWithBlockedOnlyFilters.map((e) => e.entity_id)).toEqual(
      derived.queues.deferred.map((e) => e.entity_id),
    );

    const deferredBySpace = filterDeferredEntries(
      derived.queues.deferred,
      {
        ...DEFAULT_FOCUS_SESSION_STATE.blocked,
        spaceIds: ["S_UPSTAIRS"],
      },
      graph,
      derived,
    );
    expect(deferredBySpace.map((e) => e.entity_id)).toEqual(["D_DEFERRED_DEP"]);
  });

  it("prunes stale space, bundle, and contact IDs without mutating valid IDs", () => {
    const graph = createFilterTestGraph();
    const state: FocusUiSessionState = {
      ...DEFAULT_FOCUS_SESSION_STATE,
      doNow: {
        ...DEFAULT_FOCUS_SESSION_STATE.doNow,
        spaceIds: ["S_BATH1", "S_DELETED"],
        bundleIds: ["B_GLAZING", "B_GONE"],
        contactIds: ["C_GONE"],
      },
      waiting: {
        ...DEFAULT_FOCUS_SESSION_STATE.waiting,
        contactIds: ["C_CITY", "C_GONE"],
        spaceIds: ["S_DELETED"],
      },
      blocked: {
        ...DEFAULT_FOCUS_SESSION_STATE.blocked,
        bundleIds: ["B_GONE"],
      },
    };

    const pruned = pruneFocusFilters(state, graph);
    expect(pruned.doNow.spaceIds).toEqual(["S_BATH1"]);
    expect(pruned.doNow.bundleIds).toEqual(["B_GLAZING"]);
    expect(pruned.doNow.contactIds).toEqual([]);
    expect(pruned.waiting.contactIds).toEqual(["C_CITY"]);
    expect(pruned.waiting.spaceIds).toEqual([]);
    expect(pruned.blocked.bundleIds).toEqual([]);

    // Referential identity preserved when nothing is stale
    expect(pruneFocusFilters(pruned, graph)).toBe(pruned);
  });

  it("persists and structurally validates sessionStorage payloads safely", () => {
    const store = new Map<string, string>();
    const fakeStorage = {
      getItem: (key: string) => store.get(key) ?? null,
      setItem: (key: string, value: string) => {
        store.set(key, value);
      },
      removeItem: (key: string) => {
        store.delete(key);
      },
      clear: () => store.clear(),
      key: () => null,
      length: 0,
    } as Storage;

    const custom: FocusUiSessionState = {
      ...DEFAULT_FOCUS_SESSION_STATE,
      doNow: {
        ...DEFAULT_FOCUS_SESSION_STATE.doNow,
        executionTypes: ["diy", "tbd"],
        highImpactOnly: true,
        sortMode: "most_unlocks_first",
      },
      stripCollapsed: { ready: true },
      expandedStrips: { ready: true, needsNextAction: false, review: true },
      sectionOverrides: { upcoming: false, deferred: true },
    };

    saveFocusSessionState(custom, fakeStorage);
    expect(loadFocusSessionState(fakeStorage)).toEqual(custom);

    // Malformed JSON falls back to default
    store.set(FOCUS_SESSION_STORAGE_KEY, "{not valid json");
    expect(loadFocusSessionState(fakeStorage)).toEqual(DEFAULT_FOCUS_SESSION_STATE);

    // Partially corrupted payload strips invalid enums/types cleanly
    store.set(
      FOCUS_SESSION_STORAGE_KEY,
      JSON.stringify({
        doNow: {
          executionTypes: ["diy", "invalid_type", 42, "diy"],
          priorities: ["P0", "P9"],
          spaceIds: ["S_1", "", 123, "S_1"],
          highImpactOnly: "yes",
          sortMode: "bogus",
        },
        blocked: {
          hideDateOnlyWaits: true,
          rootBlockerCategories: ["external", "unknown"],
        },
      }),
    );
    const hydrated = loadFocusSessionState(fakeStorage);
    expect(hydrated.doNow.executionTypes).toEqual(["diy"]);
    expect(hydrated.doNow.priorities).toEqual(["P0"]);
    expect(hydrated.doNow.spaceIds).toEqual(["S_1"]);
    expect(hydrated.doNow.highImpactOnly).toBe(false);
    expect(hydrated.doNow.sortMode).toBe("priority_first");
    expect(hydrated.blocked.hideDateOnlyWaits).toBe(true);
    expect(hydrated.blocked.rootBlockerCategories).toEqual(["external"]);

    // Throwing storage never crashes
    const throwingStorage = {
      getItem: () => {
        throw new Error("SecurityError");
      },
      setItem: () => {
        throw new Error("QuotaExceededError");
      },
      removeItem: () => {},
      clear: () => {},
      key: () => null,
      length: 0,
    } as Storage;
    expect(loadFocusSessionState(throwingStorage)).toEqual(DEFAULT_FOCUS_SESSION_STATE);
    expect(() => saveFocusSessionState(custom, throwingStorage)).not.toThrow();
    expect(loadFocusSessionState(null)).toEqual(DEFAULT_FOCUS_SESSION_STATE);

    // Default window.sessionStorage round-trip
    window.sessionStorage.clear();
    saveFocusSessionState(custom);
    expect(loadFocusSessionState()).toEqual(custom);
    window.sessionStorage.clear();
  });

  it("resolves Gate space via ADVANCES, Deliverable contacts via non-rejected bundle contacts, and effective priority filters", () => {
    const graph = buildTestGraph({
      spaces: [
        makeSpace("S_MAIN", { title: "Main Floor" }),
        makeSpace("S_KITCHEN", { title: "Kitchen", parent_id: "S_MAIN" }),
      ],
      bundles: [makeBundle("B_CABINETS", { title: "Cabinetry" })],
      contacts: [
        makeContact("C_JOINER", { name: "Cabinet Maker" }),
        makeContact("C_ALT", { name: "Alt Maker" }),
        makeContact("C_NO", { name: "Rejected Maker" }),
      ],
      gates: [
        makeGate("G_DELIVERY", {
          title: "Cabinet Delivery Window",
          ball_in_court: "external",
          priority: "P3",
        }),
      ],
      deliverables: [makeDeliverable("D_CABINETS", { title: "Upper Cabinets", priority: "P0" })],
      tasks: [
        makeTask("T_CALL_DELIVERY", {
          title: "Confirm Delivery Slot",
          execution_type: "outreach",
          priority: "P2",
          ball_in_court: "me",
        }),
      ],
      edges: {
        in_space: [{ entity_id: "T_CALL_DELIVERY", space_id: "S_KITCHEN" }],
        in_bundle: [{ entity_id: "D_CABINETS", bundle_id: "B_CABINETS" }],
        has_contact: [
          { entity_id: "B_CABINETS", contact_id: "C_JOINER", role: "candidate" },
          { entity_id: "B_CABINETS", contact_id: "C_ALT", role: "candidate" },
          { entity_id: "B_CABINETS", contact_id: "C_NO", role: "rejected" },
        ],
        depends_on: [{ from_id: "D_CABINETS", to_id: "G_DELIVERY" }],
        advances: [{ task_id: "T_CALL_DELIVERY", gate_id: "G_DELIVERY" }],
      },
    });
    const derived = deriveOrThrow(graph);

    // G_DELIVERY resolves to S_MAIN via ADVANCES task T_CALL_DELIVERY in S_KITCHEN
    expect(
      filterWaitingIds(
        ["G_DELIVERY"],
        { ...DEFAULT_FOCUS_SESSION_STATE.waiting, spaceIds: ["S_MAIN"] },
        graph,
        derived,
      ),
    ).toEqual(["G_DELIVERY"]);

    // G_DELIVERY inherits P0 from D_CABINETS
    expect(
      filterWaitingIds(
        ["G_DELIVERY"],
        { ...DEFAULT_FOCUS_SESSION_STATE.waiting, priorities: ["P0"] },
        graph,
        derived,
      ),
    ).toEqual(["G_DELIVERY"]);

    // D_CABINETS matches non-rejected bundle contact C_JOINER and ignores C_NO
    expect(
      filterBlockedIds(
        ["D_CABINETS"],
        { ...DEFAULT_FOCUS_SESSION_STATE.blocked, contactIds: ["C_JOINER"] },
        graph,
        derived,
      ),
    ).toEqual(["D_CABINETS"]);
    expect(
      filterBlockedIds(
        ["D_CABINETS"],
        { ...DEFAULT_FOCUS_SESSION_STATE.blocked, contactIds: ["C_NO"] },
        graph,
        derived,
      ),
    ).toEqual([]);
  });
});

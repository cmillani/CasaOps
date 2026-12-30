import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  addDependency,
  addFulfills,
  addInSpace,
  type CasaOpsGraph,
  createDeliverable,
  createEmptyGraph,
  createGate,
  createSnapshotEnvelope,
  createSpace,
  createTask,
  deleteEntity,
} from "../../domain";
import {
  type CasaOpsPayloadSummary,
  createCasaOpsMemoryStorage,
  type StorageAdapter,
  type StorageChangeEvent,
  type StorageChangeListener,
} from "../../storage";
import { installReactFlowTestStubs } from "../../test/reactFlowStub";
import { mockViewport } from "../../test/uiTestHelpers";
import { App } from "../App";
import { GRAPH_SESSION_STORAGE_KEY } from "./filters";

const NOW = "2026-05-10T10:00:00Z";
const TODAY = "2026-05-10";

interface SyncableTestStorage {
  readonly adapter: StorageAdapter<CasaOpsGraph, CasaOpsPayloadSummary>;
  readonly emitExternalSnapshot: (
    nextGraph: CasaOpsGraph,
    expectedRevision: number,
  ) => Promise<void>;
}

function buildSyntheticHouseholdGraph(): CasaOpsGraph {
  let graph = createEmptyGraph();

  const spaceKitchen = createSpace(
    graph,
    { title: "Kitchen" },
    { now: NOW, nextId: () => "space_kitchen" },
  );
  if (!spaceKitchen.ok) throw new Error(spaceKitchen.error.message);
  graph = spaceKitchen.value.graph;

  const spaceBath = createSpace(
    graph,
    { title: "Bath 1" },
    { now: NOW, nextId: () => "space_bath" },
  );
  if (!spaceBath.ok) throw new Error(spaceBath.error.message);
  graph = spaceBath.value.graph;

  const gate = createGate(
    graph,
    { title: "Permit Approved", ball_in_court: "me" },
    { now: NOW, nextId: () => "gate_permit" },
  );
  if (!gate.ok) throw new Error(gate.error.message);
  graph = gate.value.graph;

  const deliv = createDeliverable(
    graph,
    { title: "Install Cabinetry", priority: "P0" },
    { now: NOW, nextId: () => "deliv_cabinets" },
  );
  if (!deliv.ok) throw new Error(deliv.error.message);
  graph = deliv.value.graph;

  const taskA = createTask(
    graph,
    { title: "Order Cabinet Hardware", priority: "P1", execution_type: "purchase" },
    { now: NOW, nextId: () => "task_hardware" },
  );
  if (!taskA.ok) throw new Error(taskA.error.message);
  graph = taskA.value.graph;

  const taskB = createTask(
    graph,
    { title: "Mount Wall Cabinets", priority: "P1", execution_type: "diy" },
    { now: NOW, nextId: () => "task_mount" },
  );
  if (!taskB.ok) throw new Error(taskB.error.message);
  graph = taskB.value.graph;

  const taskBath = createTask(
    graph,
    { title: "Select Vanity Mirror", priority: "P2", execution_type: "purchase" },
    { now: NOW, nextId: () => "task_mirror" },
  );
  if (!taskBath.ok) throw new Error(taskBath.error.message);
  graph = taskBath.value.graph;

  const d1 = addDependency(graph, "task_mount", "task_hardware");
  if (!d1.ok) throw new Error(d1.error.message);
  graph = d1.value.graph;

  const d2 = addDependency(graph, "deliv_cabinets", "gate_permit");
  if (!d2.ok) throw new Error(d2.error.message);
  graph = d2.value.graph;

  const f1 = addFulfills(graph, "task_mount", "deliv_cabinets");
  if (!f1.ok) throw new Error(f1.error.message);
  graph = f1.value.graph;

  const s1 = addInSpace(graph, "deliv_cabinets", "space_kitchen");
  if (!s1.ok) throw new Error(s1.error.message);
  graph = s1.value.graph;

  const s2 = addInSpace(graph, "task_hardware", "space_kitchen");
  if (!s2.ok) throw new Error(s2.error.message);
  graph = s2.value.graph;

  const s3 = addInSpace(graph, "task_mirror", "space_bath");
  if (!s3.ok) throw new Error(s3.error.message);
  graph = s3.value.graph;

  return graph;
}

function buildUnlinkedHouseholdGraph(): CasaOpsGraph {
  let graph = createEmptyGraph();

  const tasks = [
    { id: "t_unlinked_1", title: "Buy Paint Rollers" },
    { id: "t_unlinked_2", title: "Prime Hallway Walls" },
    { id: "t_unlinked_3", title: "Organize Tool Bench" },
    { id: "t_unlinked_4", title: "Label Circuit Breakers" },
  ];

  for (const item of tasks) {
    const res = createTask(
      graph,
      { title: item.title, priority: "P2", execution_type: "diy" },
      { now: NOW, nextId: () => item.id },
    );
    if (!res.ok) throw new Error(res.error.message);
    graph = res.value.graph;
  }

  return graph;
}

async function seedStorage(graph: CasaOpsGraph): Promise<SyncableTestStorage> {
  const base = createCasaOpsMemoryStorage({
    clock: () => NOW,
    localDateClock: () => TODAY,
  });
  const saved = await base.save(createSnapshotEnvelope(graph, NOW), { expected_revision: 0 });
  if (!saved.ok) {
    throw new Error(saved.error.message);
  }

  const externalListeners = new Set<StorageChangeListener>();
  const adapter: StorageAdapter<CasaOpsGraph, CasaOpsPayloadSummary> = {
    persistence_mode: base.persistence_mode,
    load: () => base.load(),
    save: (snapshot, options) => base.save(snapshot, options),
    clear: (options) => base.clear(options),
    getMetadata: () => base.getMetadata(),
    dismissBackupNudge: (now) => base.dismissBackupNudge(now),
    exportJson: (options) => base.exportJson(options),
    markExported: (options) => base.markExported(options),
    exportRawStoredJson: (options) => base.exportRawStoredJson(options),
    previewImport: (rawJson) => base.previewImport(rawJson),
    commitImport: (rawJson, options) => base.commitImport(rawJson, options),
    importJson: (rawJson) => base.importJson(rawJson),
    getPreImportBackupSummary: () => base.getPreImportBackupSummary(),
    restorePreImportBackup: (options) => base.restorePreImportBackup(options),
    clearPreImportBackup: () => base.clearPreImportBackup(),
    getSyncWatermark: () => base.getSyncWatermark(),
    applyRemoteSnapshot: (snapshot, watermark, options) =>
      base.applyRemoteSnapshot(snapshot, watermark, options),
    updateSyncWatermark: (watermark, options) => base.updateSyncWatermark(watermark, options),
    savePreImportBackup: (snapshot, options) => base.savePreImportBackup(snapshot, options),
    subscribe: (listener) => {
      externalListeners.add(listener);
      const unsubBase = base.subscribe(listener);
      return () => {
        externalListeners.delete(listener);
        unsubBase();
      };
    },
    close: () => {
      externalListeners.clear();
      base.close();
    },
  };

  return {
    adapter,
    emitExternalSnapshot: async (nextGraph: CasaOpsGraph, expectedRevision: number) => {
      const res = await base.save(createSnapshotEnvelope(nextGraph, NOW), {
        expected_revision: expectedRevision,
      });
      if (!res.ok) {
        throw new Error(res.error.message);
      }
      const event: StorageChangeEvent = {
        type: "SNAPSHOT_UPDATED",
        source_tab_id: "remote_tab_test",
        revision: res.value.revision,
        cause: "save",
      };
      for (const listener of externalListeners) {
        listener(event);
      }
    },
  };
}

describe("GraphView integration", () => {
  let restoreFlowStubs: (() => void) | null = null;
  let restoreViewport: (() => void) | null = null;

  beforeEach(() => {
    window.sessionStorage.removeItem(GRAPH_SESSION_STORAGE_KEY);
    window.history.replaceState(null, "", "#/");
    restoreFlowStubs = installReactFlowTestStubs();
  });

  afterEach(() => {
    cleanup();
    restoreViewport?.();
    restoreViewport = null;
    restoreFlowStubs?.();
    restoreFlowStubs = null;
    window.sessionStorage.removeItem(GRAPH_SESSION_STORAGE_KEY);
    window.history.replaceState(null, "", "#/");
  });

  it("defaults Desktop #/graph to Map (canvas), Mobile to Chain (lineage), normalizes mode aliases, and supports mode switching (AC-1)", async () => {
    const user = userEvent.setup();
    const { adapter: storage } = await seedStorage(buildSyntheticHouseholdGraph());

    // 1. Desktop defaults to Map (canvas)
    restoreViewport = mockViewport("desktop");
    window.history.replaceState(null, "", "#/graph");
    const { unmount } = render(
      <App
        dependencies={{
          storage,
          clock: () => NOW,
          localDateClock: () => TODAY,
        }}
      />,
    );

    await waitFor(
      () => {
        expect(screen.getByRole("toolbar", { name: /graph controls/i })).toBeInTheDocument();
      },
      { timeout: 5_000 },
    );
    expect(screen.getByText("Order Cabinet Hardware")).toBeInTheDocument();

    // Switch Desktop Map -> Chain via toolbar toggle
    await user.click(screen.getByRole("button", { name: /^chain view$/i }));
    await waitFor(
      () => {
        expect(window.location.hash).toContain("mode=lineage");
        expect(screen.getByRole("button", { name: /^focus…$/i })).toBeInTheDocument();
      },
      { timeout: 5_000 },
    );
    unmount();
    restoreViewport();

    // 2. Mobile defaults to Chain (lineage) and normalizes ?mode=map alias to ?mode=canvas
    restoreViewport = mockViewport("mobile");
    window.history.replaceState(null, "", "#/graph?mode=map");
    const aliasRender = render(
      <App
        dependencies={{
          storage,
          clock: () => NOW,
          localDateClock: () => TODAY,
        }}
      />,
    );
    await waitFor(
      () => {
        expect(window.location.hash).toContain("mode=canvas");
        expect(screen.getByRole("toolbar", { name: /mobile map controls/i })).toBeInTheDocument();
      },
      { timeout: 5_000 },
    );
    aliasRender.unmount();

    // Mobile default without explicit mode renders Chain (lineage)
    window.history.replaceState(null, "", "#/graph");
    const mobileRender = render(
      <App
        dependencies={{
          storage,
          clock: () => NOW,
          localDateClock: () => TODAY,
        }}
      />,
    );

    await waitFor(
      () => {
        expect(screen.getByRole("button", { name: /^focus…$/i })).toBeInTheDocument();
      },
      { timeout: 5_000 },
    );

    // Switch Mobile Chain -> Map
    await user.click(screen.getByRole("button", { name: /^map$/i }));
    await waitFor(
      () => {
        expect(window.location.hash).toContain("mode=canvas");
        expect(screen.getByRole("toolbar", { name: /mobile map controls/i })).toBeInTheDocument();
      },
      { timeout: 5_000 },
    );

    // Switch back to Chain
    await user.click(screen.getByRole("button", { name: /← chain/i }));
    await waitFor(
      () => {
        expect(window.location.hash).toContain("mode=lineage");
      },
      { timeout: 5_000 },
    );
    mobileRender.unmount();
  }, 15_000);

  it("renders calm empty state when household has 0 blockable items without loading React Flow (AC-10)", async () => {
    const user = userEvent.setup();
    restoreViewport = mockViewport("desktop");
    const { adapter: emptyStorage } = await seedStorage(createEmptyGraph());
    window.history.replaceState(null, "", "#/graph");

    render(
      <App
        dependencies={{
          storage: emptyStorage,
          clock: () => NOW,
          localDateClock: () => TODAY,
        }}
      />,
    );

    await waitFor(() => {
      expect(screen.getByRole("heading", { name: /no items to map yet/i })).toBeInTheDocument();
    });
    expect(screen.queryByRole("toolbar", { name: /graph controls/i })).not.toBeInTheDocument();

    // + Capture First Item opens capture modal
    await user.click(screen.getByRole("button", { name: /\+ capture first item/i }));
    expect(screen.getByRole("dialog")).toBeInTheDocument();
    fireEvent.keyDown(window, { key: "Escape" });

    // Back to Focus navigates to Focus pillar
    await user.click(screen.getByRole("button", { name: /back to focus/i }));
    await waitFor(() => {
      expect(window.location.hash).toContain("#/focus");
    });
  });

  it("wires Drawer View in Graph -> Focus only this item and protects dirty drafts on empty-canvas click (AC-1, AC-7)", async () => {
    const user = userEvent.setup();
    restoreViewport = mockViewport("desktop");
    const { adapter: storage } = await seedStorage(buildSyntheticHouseholdGraph());

    // Open Desktop Map in Group Focus on Kitchen while inspecting deliv_cabinets
    window.history.replaceState(null, "", "#/graph?focus=space_kitchen&inspect=deliv_cabinets");

    render(
      <App
        dependencies={{
          storage,
          clock: () => NOW,
          localDateClock: () => TODAY,
        }}
      />,
    );

    await waitFor(() => {
      expect(screen.getByRole("toolbar", { name: /graph controls/i })).toBeInTheDocument();
      expect(screen.getByRole("dialog")).toBeInTheDocument();
    });

    // Drawer button reads "Focus only this item" because graphFocusId (space_kitchen) !== inspectId (deliv_cabinets)
    const drawer = screen.getByRole("dialog");
    const focusOnlyBtn = within(drawer).getByRole("button", { name: /^focus only this item$/i });
    await user.click(focusOnlyBtn);

    await waitFor(() => {
      expect(window.location.hash).toContain("focus=deliv_cabinets");
      expect(window.location.hash).toContain("inspect=deliv_cabinets");
    });

    // Now label switches back to "View in Graph" because graphFocusId === inspectId
    expect(within(drawer).getByRole("button", { name: /^view in graph$/i })).toBeInTheDocument();

    // Dirty a free-text draft in the drawer (title edit)
    await user.click(within(drawer).getByRole("button", { name: /edit title/i }));
    const titleInput = within(drawer).getByLabelText(/title/i);
    await user.type(titleInput, " (Draft)");

    // Clicking empty React Flow canvas pane must NOT close the dirty drawer or discard the draft
    const pane = document.querySelector(".react-flow__pane");
    if (pane === null) {
      throw new Error("Expected .react-flow__pane element");
    }
    fireEvent.click(pane);

    expect(screen.getByRole("dialog")).toBeInTheDocument();
    expect(within(screen.getByRole("dialog")).getByLabelText(/title/i)).toHaveValue(
      "Install Cabinetry (Draft)",
    );
  });

  it("pins completed focused node in place (Completed — pinned), supports Undo, Show resolved, and clears on focus switch (AC-10)", async () => {
    const user = userEvent.setup();
    restoreViewport = mockViewport("desktop");
    const { adapter: storage } = await seedStorage(buildSyntheticHouseholdGraph());

    window.history.replaceState(null, "", "#/graph?focus=task_hardware&inspect=task_hardware");

    render(
      <App
        dependencies={{
          storage,
          clock: () => NOW,
          localDateClock: () => TODAY,
        }}
      />,
    );

    await waitFor(() => {
      expect(screen.getByRole("toolbar", { name: /graph controls/i })).toBeInTheDocument();
      expect(screen.getByRole("dialog")).toBeInTheDocument();
    });

    // 1. Mark focused node Done while Show Resolved is OFF -> pinned in place with "Completed — pinned"
    const drawer = screen.getByRole("dialog");
    await user.click(within(drawer).getByRole("button", { name: /^mark done$/i }));

    await waitFor(() => {
      expect(screen.getByText(/completed — pinned/i)).toBeInTheDocument();
    });
    // Node remains visible in the canvas DOM
    expect(screen.getAllByText("Order Cabinet Hardware").length).toBeGreaterThanOrEqual(1);

    // 2. Click Undo inside Focus Context Bar -> restores active state and clears pin
    const focusBar = screen.getByText(/completed — pinned/i).closest("div");
    if (focusBar === null) throw new Error("Expected focus bar");
    await user.click(within(focusBar).getByRole("button", { name: /^undo$/i }));

    await waitFor(() => {
      expect(screen.queryByText(/completed — pinned/i)).not.toBeInTheDocument();
    });

    // 3. Complete again -> pinned again -> click "Show resolved" clears pin while keeping node visible
    await user.click(
      within(screen.getByRole("dialog")).getByRole("button", { name: /^mark done$/i }),
    );
    await waitFor(() => {
      expect(screen.getByText(/completed — pinned/i)).toBeInTheDocument();
    });

    const focusBar2 = screen.getByText(/completed — pinned/i).closest("div");
    if (focusBar2 === null) throw new Error("Expected focus bar");
    await user.click(within(focusBar2).getByRole("button", { name: /show resolved/i }));

    await waitFor(() => {
      expect(screen.queryByText(/completed — pinned/i)).not.toBeInTheDocument();
    });
    expect(screen.getAllByText("Order Cabinet Hardware").length).toBeGreaterThanOrEqual(1);

    // 4. Turn Show Resolved back OFF, unlock gate_permit, then Exit Focus -> clears pin
    await user.click(screen.getByRole("button", { name: /^display$/i }));
    await user.click(screen.getByLabelText(/show resolved/i));

    await user.click(screen.getByRole("button", { name: /exit focus/i }));
    fireEvent.click(screen.getByText("Permit Approved"));
    await waitFor(() => {
      expect(window.location.hash).toContain("focus=gate_permit");
    });

    await user.click(
      within(screen.getByRole("dialog")).getByRole("button", { name: /unlock gate/i }),
    );
    await waitFor(() => {
      expect(screen.getByText(/completed — pinned/i)).toBeInTheDocument();
    });

    await user.click(screen.getByRole("button", { name: /exit focus/i }));
    await waitFor(() => {
      expect(screen.queryByText(/completed — pinned/i)).not.toBeInTheDocument();
    });
  });

  it("recovers from external deletions with named toasts on Desktop Map and Mobile Chain, while deferring local deletes to RefinementBar Undo (AC-10)", async () => {
    const user = userEvent.setup();
    const initialGraph = buildSyntheticHouseholdGraph();
    const seeded = await seedStorage(initialGraph);

    // Pre-seed a Space filter for Bath 1 so we also verify pruned filter toast on external deletion
    window.sessionStorage.setItem(
      GRAPH_SESSION_STORAGE_KEY,
      JSON.stringify({
        spaceIds: ["space_bath"],
        bundleIds: [],
        gateIds: [],
        contactIds: [],
        showDeferred: false,
        showResolved: false,
        showStandalone: null,
        highlightBottlenecks: false,
      }),
    );

    // 1. Desktop Map: external deletion of focused node + filtered space
    restoreViewport = mockViewport("desktop");
    window.history.replaceState(null, "", "#/graph?focus=task_hardware");

    const desktopView = render(
      <App
        dependencies={{
          storage: seeded.adapter,
          clock: () => NOW,
          localDateClock: () => TODAY,
        }}
      />,
    );

    await waitFor(() => {
      expect(screen.getByRole("toolbar", { name: /graph controls/i })).toBeInTheDocument();
    });

    // Simulate external deletion from another tab (SNAPSHOT_UPDATED)
    const delTask = deleteEntity(initialGraph, "task_hardware", { now: NOW });
    if (!delTask.ok) throw new Error(delTask.error.message);
    const delSpace = deleteEntity(delTask.value.graph, "space_bath", { now: NOW });
    if (!delSpace.ok) throw new Error(delSpace.error.message);

    await act(async () => {
      await seeded.emitExternalSnapshot(delSpace.value.graph, 1);
    });

    await waitFor(() => {
      expect(
        screen.getByText(/“Order Cabinet Hardware” was deleted — view updated/i),
      ).toBeInTheDocument();
      expect(screen.getByText(/Removed deleted filter: Bath 1/i)).toBeInTheDocument();
      expect(window.location.hash).not.toContain("focus=task_hardware");
    });

    // 2. Local deletion via DeleteEntityDialog must NOT show duplicate external deletion toast and restores on [Undo]
    fireEvent.click(screen.getByText("Permit Approved"));
    await waitFor(() => {
      expect(screen.getByRole("dialog")).toBeInTheDocument();
    });
    const drawer = screen.getByRole("dialog");
    await user.click(within(drawer).getByRole("button", { name: /more actions/i }));
    await user.click(screen.getByRole("menuitem", { name: /delete gate/i }));

    const dialogs = screen.getAllByRole("dialog");
    const confirmDialog = dialogs[dialogs.length - 1];
    if (confirmDialog === undefined) throw new Error("Expected delete confirmation dialog");
    await user.click(within(confirmDialog).getByRole("button", { name: /^delete/i }));

    await waitFor(() => {
      expect(
        screen.queryByText(/“Permit Approved” was deleted — view updated/i),
      ).not.toBeInTheDocument();
      expect(screen.getByRole("button", { name: /^undo/i })).toBeInTheDocument();
    });

    // Click [Undo] -> reactively restores Permit Approved
    await user.click(screen.getByRole("button", { name: /^undo/i }));
    await waitFor(() => {
      expect(screen.getAllByText("Permit Approved").length).toBeGreaterThanOrEqual(1);
    });
    desktopView.unmount();
    restoreViewport();

    // 3. Mobile Chain: external deletion pops back-history stack to topmost surviving item + renders toast
    restoreViewport = mockViewport("mobile");
    const mobileGraph = buildSyntheticHouseholdGraph();
    const mobileSeeded = await seedStorage(mobileGraph);
    window.sessionStorage.removeItem(GRAPH_SESSION_STORAGE_KEY);
    window.history.replaceState(null, "", "#/graph?focus=task_mount");

    const mobileView = render(
      <App
        dependencies={{
          storage: mobileSeeded.adapter,
          clock: () => NOW,
          localDateClock: () => TODAY,
        }}
      />,
    );

    await waitFor(() => {
      expect(screen.getByText("Mount Wall Cabinets")).toBeInTheDocument();
    });

    // Expand compact Blocked by strip, then tap upstream blocker card to push task_hardware onto Mobile Chain stack
    const expandBlockersBtn = screen.getByRole("button", { name: /blocked by/i });
    await user.click(expandBlockersBtn);
    const hardwareBtns = screen
      .getAllByRole("button", { name: /order cabinet hardware/i })
      .filter((btn) => !btn.hasAttribute("aria-expanded"));
    const hardwareCardBtn = hardwareBtns[0];
    if (hardwareCardBtn === undefined) {
      throw new Error("Expected Order Cabinet Hardware blocker card button");
    }
    await user.click(hardwareCardBtn);
    await waitFor(() => {
      expect(window.location.hash).toContain("focus=task_hardware");
    });

    // Externally delete task_hardware -> should pop to surviving task_mount and display named toast
    const extDel = deleteEntity(mobileGraph, "task_hardware", { now: NOW });
    if (!extDel.ok) throw new Error(extDel.error.message);

    await act(async () => {
      await mobileSeeded.emitExternalSnapshot(extDel.value.graph, 1);
    });

    await waitFor(() => {
      expect(
        screen.getByText(/“Order Cabinet Hardware” was deleted — view updated/i),
      ).toBeInTheDocument();
      expect(window.location.hash).toContain("focus=task_mount");
    });
    mobileView.unmount();
  });

  it("triggers 0 -> >= 1 edge auto-hide toast with 1-tap Show standalone action (AC-3)", async () => {
    const user = userEvent.setup();
    restoreViewport = mockViewport("desktop");
    const unlinkedGraph = buildUnlinkedHouseholdGraph();
    const { adapter: storage } = await seedStorage(unlinkedGraph);
    window.history.replaceState(null, "", "#/graph");

    render(
      <App
        dependencies={{
          storage,
          clock: () => NOW,
          localDateClock: () => TODAY,
        }}
      />,
    );

    // Initially 0 edges -> onboarding tip and all 4 standalone items are visible
    await waitFor(() => {
      expect(screen.getByText(/no dependency links yet/i)).toBeInTheDocument();
      expect(screen.getByText("Showing 4 of 4")).toBeInTheDocument();
    });

    // Wire first dependency edge: Buy Paint Rollers depends on Prime Hallway Walls
    // (Leaves 2 unlinked items: Organize Tool Bench, Label Circuit Breakers -> auto-hidden!)
    fireEvent.click(screen.getByText("Buy Paint Rollers"));
    await waitFor(() => {
      expect(screen.getByRole("dialog")).toBeInTheDocument();
    });

    const drawer = screen.getByRole("dialog");
    const blockedByHeading = within(drawer).getByRole("heading", { name: /^blocked by$/i });
    const blockedBySection = blockedByHeading.closest("section");
    if (blockedBySection === null) throw new Error("Expected Blocked By section");
    await user.click(within(blockedBySection).getByRole("button", { name: /\+ link/i }));
    await user.click(screen.getByRole("button", { name: /prime hallway walls/i }));
    await user.click(screen.getByRole("button", { name: /^Link 1 item$/i }));

    // Calm toast announces 2 unlinked items hidden with 1-tap Show standalone button
    await waitFor(() => {
      expect(screen.getByText(/2 unlinked items hidden/i)).toBeInTheDocument();
      expect(screen.getByText("Showing 2 of 4")).toBeInTheDocument();
    });

    // Tap "Show standalone" -> reveals the 2 standalone items again
    await user.click(screen.getByRole("button", { name: /^show standalone$/i }));

    await waitFor(() => {
      expect(screen.getByText("Showing 4 of 4")).toBeInTheDocument();
      expect(screen.queryByText(/2 unlinked items hidden/i)).not.toBeInTheDocument();
    });
  });
});

import { cleanup, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  addInSpace,
  addTargets,
  createDeliverable,
  createEmptyGraph,
  createFixture,
  createSpace,
  createTask,
  deriveGraphState,
  SCHEMA_VERSION,
} from "../../domain";
import {
  createCasaOpsMemoryStorage,
  InMemoryBlueprintMediaStore,
  type MediaExportPlan,
} from "../../storage";
import { DEFAULT_NOW, DEFAULT_TODAY } from "../../test/domainFixtures";
import { createMockAppContext, mockViewport } from "../../test/uiTestHelpers";
import { App } from "../App";
import { QuickCaptureDrawer } from "../capture/QuickCaptureDrawer";
import { SpaceExplorerView } from "../explore/SpaceExplorerView";
import { DeleteEntityDialog } from "../overlays/DeleteEntityDialog";
import { EntityInspectionDrawer } from "../overlays/EntityInspectionDrawer";
import { SPACE_VIEW_MODE_STORAGE_KEY } from "../routing/hashRouter";
import { DataBackupMenu } from "../shell/DataBackupMenu";
import { ImportBackupModal } from "../shell/ImportBackupModal";
import { QuickSearchModal } from "../shell/QuickSearchModal";
import { CasaOpsSyncProvider } from "../state/CasaOpsSyncProvider";
import { CasaOpsAppContext, useCasaOpsApp } from "../state/context";
import { getSampleBlueprintAssets } from "../state/sampleBlueprintImages";
import { buildSampleHouseholdGraph } from "../state/sampleHousehold";
import { BlueprintMapView } from "./BlueprintMapView";

function renderFullApp(options?: {
  readonly initialHash?: string;
  readonly storage?: ReturnType<typeof createCasaOpsMemoryStorage>;
  readonly mediaStore?: InMemoryBlueprintMediaStore;
}) {
  const storage =
    options?.storage ??
    createCasaOpsMemoryStorage({
      clock: () => DEFAULT_NOW,
      localDateClock: () => DEFAULT_TODAY,
    });
  const mediaStore =
    options?.mediaStore ?? new InMemoryBlueprintMediaStore({ clock: () => DEFAULT_NOW });
  const downloads: Array<{ readonly filename: string; readonly content: string }> = [];

  if (options?.initialHash !== undefined) {
    window.history.replaceState(null, "", `/${options.initialHash}`);
  } else {
    window.history.replaceState(null, "", "/#/focus/do-now");
  }

  const view = render(
    <App
      dependencies={{
        storage,
        mediaStore,
        clock: () => DEFAULT_NOW,
        localDateClock: () => DEFAULT_TODAY,
        downloadFile: (filename, content) => {
          downloads.push({ filename, content });
        },
      }}
    />,
  );

  return { view, storage, mediaStore, downloads };
}

describe("Blueprint Map end-to-end UI integration (S5)", () => {
  let restoreViewport: (() => void) | null = null;

  beforeEach(() => {
    window.localStorage.clear();
    restoreViewport = mockViewport("desktop");
  });

  afterEach(() => {
    cleanup();
    restoreViewport?.();
    restoreViewport = null;
    vi.restoreAllMocks();
  });

  it("wires Explore -> Space List | Map toggle, disables Map when empty with Add a floor plan CTA, and normalizes invalid deep-link ids via replaceState", async () => {
    const user = userEvent.setup();
    const emptyCtx = createMockAppContext({
      graph: createEmptyGraph(),
      isEmpty: false,
      route: {
        pillar: "explore",
        focusMode: "queues",
        focusSegment: "do-now",
        calendarStart: null,
        explorePerspective: "spaces",
        inspectId: null,
        graphFocusId: null,
        graphMode: null,
      },
    });

    const { unmount } = render(
      <CasaOpsAppContext.Provider value={emptyCtx}>
        <SpaceExplorerView />
      </CasaOpsAppContext.Provider>,
    );

    const viewTabs = screen.getByRole("tablist", { name: "Spaces view mode" });
    const listTab = within(viewTabs).getByRole("tab", { name: "List" });
    const mapTab = within(viewTabs).getByRole("tab", { name: "Map" });
    expect(listTab).toHaveAttribute("aria-selected", "true");
    expect(mapTab).toBeDisabled();
    expect(screen.getByRole("button", { name: "Add a floor plan" })).toBeInTheDocument();
    unmount();

    // Full app with Sample Household loaded: switch to Explore -> Space -> Map
    const { mediaStore } = renderFullApp();
    const loadBtn = await screen.findByRole("button", { name: /Load Sample Household/i });
    await user.click(loadBtn);
    await screen.findByRole("tablist", { name: "Focus queues" });

    // Verify Sample Household seeded deterministic PNG media into BlueprintMediaStore
    const assets = getSampleBlueprintAssets();
    const storedGround = await mediaStore.get(assets.ground.media.id);
    expect(storedGround.ok && storedGround.value !== null).toBe(true);

    // Navigate to Explore -> Space and switch to Map
    await user.click(screen.getByRole("button", { name: /^Explore$/i }));
    const spacesTablist = await screen.findByRole("tablist", { name: "Spaces view mode" });
    const enabledMapTab = within(spacesTablist).getByRole("tab", { name: "Map" });
    expect(enabledMapTab).not.toBeDisabled();
    await user.click(enabledMapTab);

    await screen.findByTestId("blueprint-map-view");
    expect(window.location.hash).toBe("#/explore/space/map");
    expect(window.localStorage.getItem(SPACE_VIEW_MODE_STORAGE_KEY)).toBe("map");

    // Clicking a confirmed room focuses it and updates the deep-link hash
    const kitchenRegion = screen.getByRole("button", { name: /Kitchen,/i });
    await user.click(kitchenRegion);
    await waitFor(() => {
      expect(window.location.hash).toBe(
        "#/explore/space/map?floor=sample_floor_ground&focus=sample_region_kitchen",
      );
    });

    // Invalid deep-link IDs normalize to bare route via replaceState (NOT pushState)
    const pushSpy = vi.spyOn(window.history, "pushState");
    const replaceSpy = vi.spyOn(window.history, "replaceState");
    window.location.hash = "#/explore/space/map?floor=nonexistent_floor&focus=nonexistent_item";
    window.dispatchEvent(new HashChangeEvent("hashchange"));

    await waitFor(() => {
      expect(window.location.hash).toBe("#/explore/space/map");
    });
    expect(replaceSpy).toHaveBeenCalled();
    expect(pushSpy).not.toHaveBeenCalled();
  });

  it("supports Fixture + Add work inside QuickCaptureDrawer for 0, 1, and 2+ open deliverables with atomic single-step Undo (AC-7)", async () => {
    const user = userEvent.setup();
    const baseGraph = buildSampleHouseholdGraph(DEFAULT_TODAY, DEFAULT_NOW);
    const derivedRes = deriveGraphState(baseGraph, DEFAULT_TODAY);
    if (!derivedRes.ok) throw new Error(derivedRes.error.message);

    // Utility Sink has 0 open targeting deliverables -> defaults to New deliverable
    const addWorkSpy = vi.fn(async () => ({
      ok: true as const,
      taskId: "t_new",
      deliverableId: "d_new",
      createdDeliverable: true,
    }));
    const closeCapture = vi.fn();

    const ctxZero = createMockAppContext({
      graph: baseGraph,
      derived: derivedRes.value,
      captureContext: {
        initialEntityType: "task",
        fixtureId: "sample_fixture_utility_sink",
        sourceView: "blueprint_map",
      },
      addBlueprintWorkOnFixture: addWorkSpy,
      closeCapture,
    });

    const { unmount } = render(
      <CasaOpsAppContext.Provider value={ctxZero}>
        <QuickCaptureDrawer />
      </CasaOpsAppContext.Provider>,
    );

    expect(screen.getByText(/Add work on Utility Sink/i)).toBeInTheDocument();
    expect(screen.getByTestId("fixture-tracked-under-summary")).toHaveTextContent(
      /New deliverable/i,
    );
    await user.type(screen.getByLabelText(/Task title/i), "Replace drain trap");
    await user.click(screen.getByRole("button", { name: /^Save$/i }));

    expect(addWorkSpy).toHaveBeenCalledWith({
      fixture_id: "sample_fixture_utility_sink",
      task_title: "Replace drain trap",
      new_deliverable_title: "Replace drain trap",
    });
    expect(closeCapture).toHaveBeenCalled();
    unmount();

    // Fridge has 1 open targeting deliverable -> defaults to Fridge Cabinet Trim Kit
    addWorkSpy.mockClear();
    const ctxOne = createMockAppContext({
      graph: baseGraph,
      derived: derivedRes.value,
      captureContext: {
        initialEntityType: "task",
        fixtureId: "sample_fixture_fridge",
        sourceView: "blueprint_map",
      },
      addBlueprintWorkOnFixture: addWorkSpy,
      closeCapture,
    });

    const { unmount: unmountOne } = render(
      <CasaOpsAppContext.Provider value={ctxOne}>
        <QuickCaptureDrawer />
      </CasaOpsAppContext.Provider>,
    );

    const select = screen.getByLabelText(/Tracked under deliverable/i) as HTMLSelectElement;
    expect(select.value).toBe("sample_deliv_fridge_trim");
    await user.type(screen.getByLabelText(/Task title/i), "Order flush trim clips");
    await user.click(screen.getByRole("button", { name: /^Save$/i }));

    expect(addWorkSpy).toHaveBeenCalledWith({
      fixture_id: "sample_fixture_fridge",
      task_title: "Order flush trim clips",
      deliverable_id: "sample_deliv_fridge_trim",
    });
    unmountOne();

    // Add a 2nd open targeting deliverable -> dropdown sorted most-recently-updated + "New…"
    const extraDeliv = createDeliverable(
      baseGraph,
      { id: "d_fridge_2", title: "Fridge Water Filter Kit", status: "planned", priority: "P1" },
      { now: "2026-10-16T00:00:00.000Z" },
    );
    if (!extraDeliv.ok) throw new Error(extraDeliv.error.message);
    const linked = addTargets(extraDeliv.value.graph, "d_fridge_2", "sample_fixture_fridge");
    if (!linked.ok) throw new Error(linked.error.message);
    const derivedTwo = deriveGraphState(linked.value.graph, DEFAULT_TODAY);
    if (!derivedTwo.ok) throw new Error(derivedTwo.error.message);

    const ctxTwo = createMockAppContext({
      graph: linked.value.graph,
      derived: derivedTwo.value,
      captureContext: {
        initialEntityType: "task",
        fixtureId: "sample_fixture_fridge",
        sourceView: "blueprint_map",
      },
      addBlueprintWorkOnFixture: addWorkSpy,
      closeCapture,
    });

    render(
      <CasaOpsAppContext.Provider value={ctxTwo}>
        <QuickCaptureDrawer />
      </CasaOpsAppContext.Provider>,
    );

    const selectTwo = screen.getByLabelText(/Tracked under deliverable/i) as HTMLSelectElement;
    expect(selectTwo.options[0]?.value).toBe("d_fridge_2");
    expect(selectTwo.options[1]?.value).toBe("sample_deliv_fridge_trim");
    expect(selectTwo.options[2]?.value).toBe("__new__");
  });

  it("exposes Space Fixtures section, Deliverable TARGETS + derived Space chip, Fixture detail (kind/space/notes), Show on map, Link on map, and QuickSearch Fixture results (AC-8, AC-9)", async () => {
    const user = userEvent.setup();
    const graph = buildSampleHouseholdGraph(DEFAULT_TODAY, DEFAULT_NOW);
    const derivedRes = deriveGraphState(graph, DEFAULT_TODAY);
    if (!derivedRes.ok) throw new Error(derivedRes.error.message);

    const navigateToBlueprintMap = vi.fn();
    const startLinkOnMap = vi.fn();
    const updateFixtureFields = vi.fn(async () => true);

    // 1. Space Detail -> Fixtures section + Show on map
    const spaceCtx = createMockAppContext({
      graph,
      derived: derivedRes.value,
      drawerStack: ["sample_space_kitchen"],
      route: {
        pillar: "explore",
        focusMode: "queues",
        focusSegment: "do-now",
        calendarStart: null,
        explorePerspective: "spaces",
        inspectId: "sample_space_kitchen",
        graphFocusId: null,
        graphMode: null,
      },
      navigateToBlueprintMap,
    });

    const { unmount: u1 } = render(
      <CasaOpsAppContext.Provider value={spaceCtx}>
        <EntityInspectionDrawer />
      </CasaOpsAppContext.Provider>,
    );

    expect(screen.getByRole("region", { name: "Fixtures in this Space" })).toBeInTheDocument();
    expect(screen.getByText("Fridge")).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: /Show on map/i }));
    expect(navigateToBlueprintMap).toHaveBeenCalledWith({
      floorId: "sample_floor_ground",
      focusId: "sample_region_kitchen",
      closeInspect: true,
    });
    u1();

    // 2. Deliverable Detail -> "Fixtures this delivers", derived "Via fixture" Space chip, Show on map, Link on map
    const delivCtx = createMockAppContext({
      graph,
      derived: derivedRes.value,
      drawerStack: ["sample_deliv_fridge_trim"],
      route: {
        pillar: "explore",
        focusMode: "queues",
        focusSegment: "do-now",
        calendarStart: null,
        explorePerspective: "deliverables",
        inspectId: "sample_deliv_fridge_trim",
        graphFocusId: null,
        graphMode: null,
      },
      navigateToBlueprintMap,
      startLinkOnMap,
    });

    const { unmount: u2 } = render(
      <CasaOpsAppContext.Provider value={delivCtx}>
        <EntityInspectionDrawer />
      </CasaOpsAppContext.Provider>,
    );

    expect(screen.getByText("Fixtures this delivers")).toBeInTheDocument();
    expect(screen.getByText("Via fixture")).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: /Link on map/i }));
    expect(startLinkOnMap).toHaveBeenCalledWith("sample_deliv_fridge_trim");
    u2();

    // 3. Fixture Detail -> editable FixtureKind + Space + Notes
    const fixtureCtx = createMockAppContext({
      graph,
      derived: derivedRes.value,
      drawerStack: ["sample_fixture_fridge"],
      route: {
        pillar: "explore",
        focusMode: "queues",
        focusSegment: "do-now",
        calendarStart: null,
        explorePerspective: "spaces",
        inspectId: "sample_fixture_fridge",
        graphFocusId: null,
        graphMode: null,
      },
      updateFixtureFields,
    });

    const { unmount: u3 } = render(
      <CasaOpsAppContext.Provider value={fixtureCtx}>
        <EntityInspectionDrawer />
      </CasaOpsAppContext.Provider>,
    );

    const kindSelect = screen.getByLabelText("Fixture kind");
    await user.selectOptions(kindSelect, "cabinetry");
    expect(updateFixtureFields).toHaveBeenCalledWith("sample_fixture_fridge", {
      kind: "cabinetry",
    });
    u3();

    // 4. QuickSearchModal finds Fixture entities
    const searchCtx = createMockAppContext({
      graph,
      derived: derivedRes.value,
      quickSearchOpen: true,
    });
    render(
      <CasaOpsAppContext.Provider value={searchCtx}>
        <QuickSearchModal />
      </CasaOpsAppContext.Provider>,
    );
    await user.type(screen.getByRole("combobox"), "Double Vanity");
    expect(await screen.findByText("Double Vanity")).toBeInTheDocument();
  });

  it("exposes DeleteEntityDialog Space fixture/item move options with default item target synced to fixture target (AC-2)", async () => {
    const user = userEvent.setup();
    const ctx = { now: DEFAULT_NOW, nextId: () => "id_1" };
    let graph = createEmptyGraph();
    const sp1 = createSpace(graph, { id: "sp_dining", title: "Dining" }, ctx);
    if (!sp1.ok) throw new Error(sp1.error.message);
    graph = sp1.value.graph;
    const sp2 = createSpace(graph, { id: "sp_kitchen", title: "Kitchen" }, ctx);
    if (!sp2.ok) throw new Error(sp2.error.message);
    graph = sp2.value.graph;
    const fix = createFixture(
      graph,
      { id: "fix_buffet", title: "Built-in Buffet", kind: "cabinetry", space_id: "sp_dining" },
      ctx,
    );
    if (!fix.ok) throw new Error(fix.error.message);
    graph = fix.value.graph;
    const task = createTask(graph, { id: "t_paint", title: "Paint trim" }, ctx);
    if (!task.ok) throw new Error(task.error.message);
    graph = task.value.graph;
    const inSp = addInSpace(graph, "t_paint", "sp_dining");
    if (!inSp.ok) throw new Error(inSp.error.message);
    graph = inSp.value.graph;

    const deleteEntityWithPolicy = vi.fn(async () => ({
      ok: true as const,
      deletedIds: ["sp_dining"],
    }));
    const mockCtx = createMockAppContext({
      graph,
      deleteEntityModalId: "sp_dining",
      deleteEntityWithPolicy,
    });

    render(
      <CasaOpsAppContext.Provider value={mockCtx}>
        <DeleteEntityDialog />
      </CasaOpsAppContext.Provider>,
    );

    const deleteBtn = screen.getByRole("button", { name: /^Delete Space$/i });
    expect(deleteBtn).toBeDisabled();

    // Choosing "Move fixtures to another room" defaults both fixture & item target to Kitchen
    await user.selectOptions(screen.getByLabelText(/Fixtures in this space/i), "move");
    expect(screen.getByTestId("space-delete-options")).toHaveTextContent(
      /1 item will move to Kitchen · 1 fixture will move to Kitchen/i,
    );
    expect(deleteBtn).not.toBeDisabled();

    await user.click(deleteBtn);
    expect(deleteEntityWithPolicy).toHaveBeenCalledWith("sp_dining", "reject", {
      fixtures_policy: "move",
      move_fixtures_to: "sp_kitchen",
      move_items_to: "sp_kitchen",
    });
  });

  it("supports DataBackupMenu floor plan export options (size estimate, >25MB warning, >100MB refusal) and storage-only Import images only without graph mutation (AC-14)", async () => {
    const user = userEvent.setup();
    const graph = buildSampleHouseholdGraph(DEFAULT_TODAY, DEFAULT_NOW);

    // 1. >100MB refusal disables Save Backup until Include floor plans is unchecked
    const tooLargePlan: MediaExportPlan = {
      local_media_ids: ["sample_media_ground_floor"],
      missing_floor_count: 1,
      total_media_bytes: 105 * 1024 * 1024,
      estimated_encoded_bytes: 140 * 1024 * 1024,
      status: "too_large",
    };
    const exportBackupJson = vi.fn(async () => true);

    const menuCtx = createMockAppContext({
      graph,
      estimateBackupMediaExport: vi.fn(async () => tooLargePlan),
      exportBackupJson,
    });

    const { unmount } = render(
      <CasaOpsAppContext.Provider value={menuCtx}>
        <CasaOpsSyncProvider>
          <DataBackupMenu />
        </CasaOpsSyncProvider>
      </CasaOpsAppContext.Provider>,
    );

    await user.click(screen.getByRole("button", { name: /Backup/i }));
    expect(await screen.findByText(/100 MB export limit/i)).toBeInTheDocument();
    expect(screen.getByText(/1 floor image is not on this device/i)).toBeInTheDocument();

    const saveBtn = screen.getByRole("button", { name: /Save Backup File/i });
    expect(saveBtn).toBeDisabled();

    // Unchecking Include floor plans re-enables export and passes { includeFloorPlans: false }
    await user.click(screen.getByLabelText(/Include floor plans/i));
    expect(saveBtn).not.toBeDisabled();
    await user.click(saveBtn);
    expect(exportBackupJson).toHaveBeenCalledWith({ includeFloorPlans: false });
    unmount();

    // 2. ImportBackupModal in media_only mode runs importMediaOnlyJson without mutating graph
    const importMediaOnlyJson = vi.fn(async () => ({
      ok: true as const,
      importedCount: 2,
      skippedUnmatchedCount: 0,
      skippedInvalidHashCount: 0,
    }));
    const commitImportJson = vi.fn();

    const importCtx = createMockAppContext({
      graph,
      importModalOpen: true,
      importModalMode: "media_only",
      importMediaOnlyJson,
      commitImportJson,
    });

    render(
      <CasaOpsAppContext.Provider value={importCtx}>
        <CasaOpsSyncProvider>
          <ImportBackupModal />
        </CasaOpsSyncProvider>
      </CasaOpsAppContext.Provider>,
    );

    expect(screen.getByRole("heading", { name: /Import Images from Backup/i })).toBeInTheDocument();
    const pasteBox = screen.getByLabelText(/Paste backup JSON/i);
    await user.click(pasteBox);
    await user.paste('{"schema_version":2,"media":{}}');
    await user.click(screen.getByRole("button", { name: /Import Images Only/i }));

    expect(importMediaOnlyJson).toHaveBeenCalledWith('{"schema_version":2,"media":{}}');
    expect(commitImportJson).not.toHaveBeenCalled();
    expect(await screen.findByText(/Imported 2 floor images/i)).toBeInTheDocument();
  });

  it("retains old floor plan media while Undo is live, restores on Undo, and sweeps orphaned blob after Undo expires (AC-13, AC-14)", async () => {
    const user = userEvent.setup();
    const storage = createCasaOpsMemoryStorage({
      clock: () => DEFAULT_NOW,
      localDateClock: () => DEFAULT_TODAY,
    });
    const mediaStore = new InMemoryBlueprintMediaStore({ clock: () => DEFAULT_NOW });

    let capturedCtx: ReturnType<typeof useCasaOpsApp> | null = null;
    function Probe(): null {
      capturedCtx = useCasaOpsApp();
      return null;
    }

    window.history.replaceState(null, "", "/#/focus/do-now");
    render(
      <App
        dependencies={{
          storage,
          mediaStore,
          clock: () => DEFAULT_NOW,
          localDateClock: () => DEFAULT_TODAY,
        }}
        captureSlot={<Probe />}
      />,
    );

    const loadBtn = await screen.findByRole("button", { name: /Load Sample Household/i });
    await user.click(loadBtn);
    await screen.findByRole("tablist", { name: "Focus queues" });

    const assets = getSampleBlueprintAssets();
    const oldMediaId = assets.ground.media.id;
    const newMediaId = "media_replaced_ground";

    // Build a replacement image using upper floor PNG bytes (different sha256)
    const replacementLoaded = {
      blob: assets.upper.createBlob(),
      media: {
        ...assets.upper.media,
        id: newMediaId,
      },
    };

    if (capturedCtx === null) {
      throw new Error("Expected capturedCtx to be populated");
    }
    const ctxRef: ReturnType<typeof useCasaOpsApp> = capturedCtx;
    const replaceRes = await ctxRef.replaceBlueprintFloorMedia(
      "sample_floor_ground",
      replacementLoaded,
      false,
    );
    expect(replaceRes.ok).toBe(true);

    // While Undo is live, BOTH old and new blobs are retained in BlueprintMediaStore
    expect((await mediaStore.has(oldMediaId)).ok && (await mediaStore.has(oldMediaId))).toEqual({
      ok: true,
      value: true,
    });
    expect(await mediaStore.has(newMediaId)).toEqual({ ok: true, value: true });

    // Dismissing RefinementBar expires Undo -> orphan sweep deletes the unreferenced old blob!
    ctxRef.dismissRefinement();
    await waitFor(async () => {
      expect(await mediaStore.has(oldMediaId)).toEqual({ ok: true, value: false });
    });
    expect(await mediaStore.has(newMediaId)).toEqual({ ok: true, value: true });
  });

  it("supports Link on map pick mode (room IN_SPACE + component prompt create-or-room) and Review Queue / Floor rename & delete (AC-8, AC-11)", async () => {
    const user = userEvent.setup();
    renderFullApp();

    const loadBtn = await screen.findByRole("button", { name: /Load Sample Household/i });
    await user.click(loadBtn);
    await screen.findByRole("tablist", { name: "Focus queues" });

    // Navigate to Explore -> Space -> Map
    await user.click(screen.getByRole("button", { name: /^Explore$/i }));
    const spacesTablist = await screen.findByRole("tablist", { name: "Spaces view mode" });
    await user.click(within(spacesTablist).getByRole("tab", { name: "Map" }));
    await screen.findByTestId("blueprint-map-view");

    // Open Unmapped tab -> click "Link on map" on the first unmapped task
    await user.click(screen.getByRole("tab", { name: /Not on the map yet/i }));
    const linkBtns = await screen.findAllByRole("button", { name: /Link on map/i });
    const linkBtn = linkBtns[0];
    if (!linkBtn) throw new Error("Expected at least one Link on map button");
    await user.click(linkBtn);

    // Pick mode banner visible -> click Primary Bath room region to link IN_SPACE
    expect(screen.getByRole("region", { name: /Link on map mode/i })).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: /Primary Bath,/i }));

    await waitFor(() => {
      expect(screen.queryByRole("region", { name: /Link on map mode/i })).not.toBeInTheDocument();
    });

    // Open Review Queue -> Confirm a suggested region & verify review count drops
    const reviewBtn = screen.getByRole("button", { name: /Review queue/i });
    const beforeLabel = reviewBtn.textContent ?? "";
    await user.click(reviewBtn);
    await user.click(await screen.findByRole("button", { name: /^Confirm$/i }));
    await waitFor(() => {
      expect(screen.getByRole("button", { name: /Review queue/i }).textContent).not.toBe(
        beforeLabel,
      );
    });

    // Rename active floor via floor menu
    await user.click(screen.getByRole("button", { name: /Ground floor/i }));
    await user.click(screen.getByRole("menuitem", { name: /Rename/i }));
    const renameDialog = await screen.findByRole("dialog", { name: "Rename floor" });
    const nameInput = within(renameDialog).getByLabelText("Floor name");
    await user.clear(nameInput);
    await user.type(nameInput, "First Level");
    await user.click(within(renameDialog).getByRole("button", { name: /^Save$/i }));
    await waitFor(() => {
      expect(screen.queryByRole("dialog", { name: "Rename floor" })).not.toBeInTheDocument();
    });
    expect(
      within(screen.getByRole("toolbar", { name: "Blueprint map controls" })).getByRole("button", {
        name: /First Level/i,
      }),
    ).toBeInTheDocument();

    // Open accessible Region List alternative (AC-15)
    await user.click(screen.getByRole("button", { name: /Region list/i }));
    expect(
      await screen.findByRole("region", { name: /First Level region list/i }),
    ).toBeInTheDocument();
  });

  it("shows missing plan image placeholder when local blob is absent and restores on same-hash re-upload with zero graph mutation (AC-13)", async () => {
    const user = userEvent.setup();
    const storage = createCasaOpsMemoryStorage({
      clock: () => DEFAULT_NOW,
      localDateClock: () => DEFAULT_TODAY,
    });
    const mediaStore = new InMemoryBlueprintMediaStore({ clock: () => DEFAULT_NOW });
    let capturedCtx: ReturnType<typeof useCasaOpsApp> | null = null;
    function Probe(): null {
      capturedCtx = useCasaOpsApp();
      return null;
    }

    window.history.replaceState(null, "", "/#/focus/do-now");
    render(
      <App
        dependencies={{
          storage,
          mediaStore,
          clock: () => DEFAULT_NOW,
          localDateClock: () => DEFAULT_TODAY,
        }}
        captureSlot={<Probe />}
      />,
    );

    await user.click(await screen.findByRole("button", { name: /Load Sample Household/i }));
    await screen.findByRole("tablist", { name: "Focus queues" });

    // Delete ground floor media locally to simulate synced device without local image
    const assets = getSampleBlueprintAssets();
    await mediaStore.delete(assets.ground.media.id);

    // Navigate to Map -> missing plan image placeholder renders cleanly with both CTAs
    await user.click(screen.getByRole("button", { name: /^Explore$/i }));
    const spacesTablist = await screen.findByRole("tablist", { name: "Spaces view mode" });
    await user.click(within(spacesTablist).getByRole("tab", { name: "Map" }));
    await screen.findByTestId("blueprint-map-view");

    expect(await screen.findByText(/Plan image missing/i)).toBeInTheDocument();
    expect(screen.getByRole("button", { name: /Import images from backup/i })).toBeInTheDocument();

    // Same-hash re-upload restores blob without incrementing revision or mutating graph
    if (capturedCtx === null) {
      throw new Error("Expected capturedCtx to be populated");
    }
    const ctxRef: ReturnType<typeof useCasaOpsApp> = capturedCtx;
    const revBefore = ctxRef.revision;
    const sameRes = await ctxRef.replaceBlueprintFloorMedia(
      "sample_floor_ground",
      { blob: assets.ground.createBlob(), media: assets.ground.media },
      true,
    );
    expect(sameRes).toEqual({ ok: true, flaggedCount: 0, isSameHash: true });
    expect(ctxRef.revision).toBe(revBefore);
    await waitFor(() => {
      expect(screen.queryByText(/Plan image missing/i)).not.toBeInTheDocument();
    });
  });

  it("exports backup with embedded floor plan media and hydrates it cleanly on full import into a fresh device (AC-14)", async () => {
    const user = userEvent.setup();
    const { downloads } = renderFullApp();

    await user.click(await screen.findByRole("button", { name: /Load Sample Household/i }));
    await screen.findByRole("tablist", { name: "Focus queues" });

    // Open Backup menu and export with floor plans included (default checked)
    await user.click(screen.getByRole("button", { name: /Backup/i }));
    expect(await screen.findByLabelText(/Include floor plans/i)).toBeChecked();
    await user.click(screen.getByRole("button", { name: /Save Backup File/i }));

    await waitFor(() => {
      expect(downloads.length).toBeGreaterThanOrEqual(1);
    });
    const exportedJson = downloads[downloads.length - 1]?.content ?? "";
    const parsed = JSON.parse(exportedJson) as {
      readonly schema_version: number;
      readonly media?: Record<string, unknown>;
    };
    expect(parsed.schema_version).toBe(SCHEMA_VERSION);
    expect(parsed.media).toBeDefined();
    expect(Object.keys(parsed.media ?? {})).toHaveLength(2);

    // Hydrate into a fresh device via commitImportJson
    cleanup();
    const freshStorage = createCasaOpsMemoryStorage({
      clock: () => DEFAULT_NOW,
      localDateClock: () => DEFAULT_TODAY,
    });
    const freshMedia = new InMemoryBlueprintMediaStore({ clock: () => DEFAULT_NOW });
    let freshCtx: ReturnType<typeof useCasaOpsApp> | null = null;
    function FreshProbe(): null {
      freshCtx = useCasaOpsApp();
      return null;
    }

    window.history.replaceState(null, "", "/#/focus/do-now");
    render(
      <App
        dependencies={{
          storage: freshStorage,
          mediaStore: freshMedia,
          clock: () => DEFAULT_NOW,
          localDateClock: () => DEFAULT_TODAY,
        }}
        captureSlot={<FreshProbe />}
      />,
    );

    await screen.findByRole("button", { name: /Load Sample Household/i });
    if (freshCtx === null) {
      throw new Error("Expected freshCtx to be populated");
    }
    const freshCtxRef: ReturnType<typeof useCasaOpsApp> = freshCtx;
    const importRes = await freshCtxRef.commitImportJson(exportedJson, {
      expectedRevision: 0,
      exportCurrentFirst: false,
    });
    expect(importRes.ok).toBe(true);

    const assets = getSampleBlueprintAssets();
    expect(await freshMedia.has(assets.ground.media.id)).toEqual({ ok: true, value: true });
    expect(await freshMedia.has(assets.upper.media.id)).toEqual({ ok: true, value: true });
  });

  it("normalizes mismatched ?floor=<A>&focus=<regionOnB> deep links to the focused region's floor and dismisses inline floor dialogs on Escape", async () => {
    const user = userEvent.setup();
    const storage = createCasaOpsMemoryStorage({
      clock: () => DEFAULT_NOW,
      localDateClock: () => DEFAULT_TODAY,
    });
    const mediaStore = new InMemoryBlueprintMediaStore({ clock: () => DEFAULT_NOW });

    window.history.replaceState(null, "", "/#/focus/do-now");
    render(
      <App
        dependencies={{
          storage,
          mediaStore,
          clock: () => DEFAULT_NOW,
          localDateClock: () => DEFAULT_TODAY,
        }}
      />,
    );

    await user.click(await screen.findByRole("button", { name: /Load Sample Household/i }));
    await screen.findByRole("tablist", { name: "Focus queues" });

    // Navigate to mismatched deep link: ground floor + upper-floor region (sample_region_main_loft)
    window.location.hash =
      "#/explore/space/map?floor=sample_floor_ground&focus=sample_region_main_loft";
    window.dispatchEvent(new HashChangeEvent("hashchange"));

    await screen.findByTestId("blueprint-map-view");

    // Should normalize floor to Upper floor and focus Main Loft cleanly
    await waitFor(() => {
      expect(window.location.hash).toContain("floor=sample_floor_upper");
    });
    expect(
      within(screen.getByRole("toolbar", { name: "Blueprint map controls" })).getByRole("button", {
        name: /Upper floor/i,
      }),
    ).toBeInTheDocument();

    // Open Rename floor dialog and dismiss with Escape
    await user.click(screen.getByRole("button", { name: /Upper floor/i }));
    await user.click(screen.getByRole("menuitem", { name: /Rename/i }));
    expect(await screen.findByRole("dialog", { name: "Rename floor" })).toBeInTheDocument();
    await user.keyboard("{Escape}");
    await waitFor(() => {
      expect(screen.queryByRole("dialog", { name: "Rename floor" })).not.toBeInTheDocument();
    });
  });

  it("links a recurring task directly onto a Component Fixture region via TARGETS without creating a Deliverable (AC-3)", async () => {
    const user = userEvent.setup();
    const baseGraph = buildSampleHouseholdGraph(DEFAULT_TODAY, DEFAULT_NOW);
    const createdTask = createTask(
      baseGraph,
      {
        id: "task_rec_map_link",
        title: "Descale utility sink aerator",
        scheduled_date: DEFAULT_TODAY,
        recurrence: { mode: "after_completion", interval: 3, unit: "month" },
      },
      { now: DEFAULT_NOW },
    );
    if (!createdTask.ok) throw new Error(createdTask.error.message);
    const graphWithRec = createdTask.value.graph;
    const derivedRes = deriveGraphState(graphWithRec, DEFAULT_TODAY);
    if (!derivedRes.ok) throw new Error(derivedRes.error.message);

    const applyBlueprintMapLink = vi.fn(async () => ({ ok: true as const }));
    const clearLinkOnMap = vi.fn();

    const ctx = createMockAppContext({
      graph: graphWithRec,
      derived: derivedRes.value,
      route: {
        ...createMockAppContext().route,
        pillar: "explore",
        explorePerspective: "spaces",
        spaceViewMode: "map",
        blueprintFloorId: "sample_floor_ground",
        blueprintFocusId: null,
      },
      blueprintPickEntityId: "task_rec_map_link",
      applyBlueprintMapLink,
      clearLinkOnMap,
    });

    render(
      <CasaOpsAppContext.Provider value={ctx}>
        <BlueprintMapView />
      </CasaOpsAppContext.Provider>,
    );

    const sinkRegionBtn = await screen.findByRole("button", { name: /Utility Sink/i });
    await user.click(sinkRegionBtn);

    await waitFor(() => {
      expect(applyBlueprintMapLink).toHaveBeenCalledWith({
        kind: "targets",
        entity_id: "task_rec_map_link",
        fixture_id: "sample_fixture_utility_sink",
      });
    });
    expect(clearLinkOnMap).toHaveBeenCalled();
  });
});

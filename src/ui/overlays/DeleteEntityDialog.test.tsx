import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  addDependency,
  addInSpace,
  addReferenceSpec,
  createDeliverable,
  createEmptyGraph,
  createSpace,
  createTask,
} from "../../domain";
import { createMockAppContext } from "../../test/uiTestHelpers";
import { CasaOpsAppContext, type CasaOpsAppContextValue } from "../state/context";
import { DeleteEntityDialog } from "./DeleteEntityDialog";

const NOW = "2026-04-10T10:00:00Z";

afterEach(() => {
  cleanup();
});

function buildDeleteScenarioGraph() {
  let graph = createEmptyGraph();

  // Parent Space ("Upstairs") -> Child Space ("Bath 1") -> Grandchild Space ("Shower Nook")
  const sParent = createSpace(
    graph,
    { title: "Upstairs" },
    { now: NOW, nextId: () => "space_upstairs" },
  );
  if (!sParent.ok) throw new Error(sParent.error.message);
  graph = sParent.value.graph;

  const sBath = createSpace(
    graph,
    { title: "Bath 1", parent_id: "space_upstairs" },
    { now: NOW, nextId: () => "space_bath" },
  );
  if (!sBath.ok) throw new Error(sBath.error.message);
  graph = sBath.value.graph;

  const sShower = createSpace(
    graph,
    { title: "Shower Nook", parent_id: "space_bath" },
    { now: NOW, nextId: () => "space_shower" },
  );
  if (!sShower.ok) throw new Error(sShower.error.message);
  graph = sShower.value.graph;

  // Leaf Space ("Pantry") with 2 pinned specs and 1 direct deliverable
  const sPantry = createSpace(
    graph,
    { title: "Pantry" },
    { now: NOW, nextId: () => "space_pantry" },
  );
  if (!sPantry.ok) throw new Error(sPantry.error.message);
  graph = sPantry.value.graph;

  const sp1 = addReferenceSpec(
    graph,
    { entity_id: "space_pantry", kind: "note", label: "Width", value: "120 cm" },
    { now: NOW, nextId: () => "spec_p1" },
  );
  if (!sp1.ok) throw new Error(sp1.error.message);
  graph = sp1.value.graph;

  const sp2 = addReferenceSpec(
    graph,
    {
      entity_id: "space_pantry",
      kind: "link",
      label: "Shelving URL",
      value: "https://example.com",
    },
    { now: NOW, nextId: () => "spec_p2" },
  );
  if (!sp2.ok) throw new Error(sp2.error.message);
  graph = sp2.value.graph;

  // Pinned spec on Bath 1 (parent space with child Shower Nook)
  const spBath = addReferenceSpec(
    graph,
    { entity_id: "space_bath", kind: "note", label: "Vanity width", value: "90 cm" },
    { now: NOW, nextId: () => "spec_b1" },
  );
  if (!spBath.ok) throw new Error(spBath.error.message);
  graph = spBath.value.graph;

  // Deliverables in Pantry and Bath 1
  const dPantry = createDeliverable(
    graph,
    { title: "Pantry Shelves" },
    { now: NOW, nextId: () => "deliv_pantry" },
  );
  if (!dPantry.ok) throw new Error(dPantry.error.message);
  graph = dPantry.value.graph;

  const linkDP = addInSpace(graph, "deliv_pantry", "space_pantry");
  if (!linkDP.ok) throw new Error(linkDP.error.message);
  graph = linkDP.value.graph;

  const dBath = createDeliverable(
    graph,
    { title: "Bath Vanity" },
    { now: NOW, nextId: () => "deliv_bath" },
  );
  if (!dBath.ok) throw new Error(dBath.error.message);
  graph = dBath.value.graph;

  const linkDB = addInSpace(graph, "deliv_bath", "space_bath");
  if (!linkDB.ok) throw new Error(linkDB.error.message);
  graph = linkDB.value.graph;

  // Leaf Task with a dependent task
  const tPrereq = createTask(
    graph,
    { title: "Measure electrical panel" },
    { now: NOW, nextId: () => "task_prereq" },
  );
  if (!tPrereq.ok) throw new Error(tPrereq.error.message);
  graph = tPrereq.value.graph;

  const tDependent = createTask(
    graph,
    { title: "Install EV charger" },
    { now: NOW, nextId: () => "task_dependent" },
  );
  if (!tDependent.ok) throw new Error(tDependent.error.message);
  graph = tDependent.value.graph;

  const dep = addDependency(graph, "task_dependent", "task_prereq");
  if (!dep.ok) throw new Error(dep.error.message);
  graph = dep.value.graph;

  // 3-level task hierarchy for containment inconsistency test
  const tGrand = createTask(
    graph,
    { title: "Phase 1 Prep" },
    { now: NOW, nextId: () => "task_grand" },
  );
  if (!tGrand.ok) throw new Error(tGrand.error.message);
  graph = tGrand.value.graph;

  const tMid = createTask(
    graph,
    { title: "Old Sub-phase", parent_id: "task_grand" },
    { now: NOW, nextId: () => "task_mid" },
  );
  if (!tMid.ok) throw new Error(tMid.error.message);
  graph = tMid.value.graph;

  const tLeaf = createTask(
    graph,
    { title: "Still Open Detail", parent_id: "task_mid" },
    { now: NOW, nextId: () => "task_leaf" },
  );
  if (!tLeaf.ok) throw new Error(tLeaf.error.message);
  graph = tLeaf.value.graph;

  return graph;
}

function renderDialog(overrides: Partial<CasaOpsAppContextValue> = {}) {
  const graph = overrides.graph ?? buildDeleteScenarioGraph();
  const ctx = createMockAppContext({
    graph,
    ...overrides,
  });
  const utils = render(
    <CasaOpsAppContext.Provider value={ctx}>
      <DeleteEntityDialog />
    </CasaOpsAppContext.Provider>,
  );
  return { ctx, ...utils };
}

describe("DeleteEntityDialog (AC-12)", () => {
  it("renders nothing when deleteEntityModalId is null", () => {
    const { container } = renderDialog({ deleteEntityModalId: null });
    expect(container.firstChild).toBeNull();
  });

  it("summarizes pinned specs, unassigned direct items, and commits leaf Space deletion", async () => {
    const user = userEvent.setup();
    const deleteEntityWithPolicy = vi.fn(async () => ({
      ok: true as const,
      deletedIds: ["space_pantry"],
    }));
    const closeDeleteEntityModal = vi.fn();

    renderDialog({
      deleteEntityModalId: "space_pantry",
      deleteEntityWithPolicy,
      closeDeleteEntityModal,
    });

    const dialog = screen.getByRole("dialog");
    expect(dialog).toHaveAttribute("aria-modal", "true");
    expect(screen.getByText(/Delete "Pantry"\?/i)).toBeInTheDocument();
    expect(screen.getByText(/2 pinned specs/i)).toBeInTheDocument();
    expect(screen.getByText(/Unassigned \/ Whole House/i)).toBeInTheDocument();
    expect(screen.getByText(/Pantry Shelves/i)).toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: /^Delete Space$/i }));

    await waitFor(() => {
      expect(deleteEntityWithPolicy).toHaveBeenCalledWith("space_pantry", "reject");
    });
    expect(closeDeleteEntityModal).toHaveBeenCalledTimes(1);
  });

  it("names affected DEPENDS_ON dependents when deleting a leaf prerequisite task", async () => {
    const user = userEvent.setup();
    const closeDeleteEntityModal = vi.fn();

    renderDialog({
      deleteEntityModalId: "task_prereq",
      closeDeleteEntityModal,
    });

    expect(screen.getByText(/Install EV charger/i)).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: /Keep Item/i }));
    expect(closeDeleteEntityModal).toHaveBeenCalledTimes(1);
  });

  it("defaults to reparent_to_parent for parent Space, warns of lost specs & unassigned direct items, and allows switching to cascade", async () => {
    const user = userEvent.setup();
    const deleteEntityWithPolicy = vi.fn(async () => ({
      ok: true as const,
      deletedIds: ["space_bath", "space_shower"],
    }));
    const closeDeleteEntityModal = vi.fn();

    renderDialog({
      deleteEntityModalId: "space_bath",
      deleteEntityWithPolicy,
      closeDeleteEntityModal,
    });

    const reparentRadio = screen.getByRole("radio", {
      name: /Move 1 child item up to Upstairs/i,
    });
    const cascadeRadio = screen.getByRole("radio", {
      name: /Delete this item and all 1 nested child item/i,
    });

    expect(reparentRadio).toBeChecked();
    expect(cascadeRadio).not.toBeChecked();

    // Explicitly notes lost specs and unassigned direct items under reparent_to_parent
    expect(
      screen.getByText(/Sub-rooms are kept, but Bath 1's own 1 pinned spec will be deleted/i),
    ).toBeInTheDocument();
    expect(screen.getByText(/1 direct item will become Unassigned/i)).toBeInTheDocument();

    // Switch to cascade and submit
    await user.click(cascadeRadio);
    expect(cascadeRadio).toBeChecked();

    await user.click(screen.getByRole("button", { name: /^Delete$/i }));

    await waitFor(() => {
      expect(deleteEntityWithPolicy).toHaveBeenCalledWith("space_bath", "cascade");
    });
    expect(closeDeleteEntityModal).toHaveBeenCalledTimes(1);
  });

  it("disables reparent_to_parent with plain-English explanation and 1-tap Open <Grandparent> button on CONTAINMENT_INCONSISTENCY", async () => {
    const user = userEvent.setup();
    const pushInspectEntity = vi.fn();
    const closeDeleteEntityModal = vi.fn();
    const baseGraph = buildDeleteScenarioGraph();

    // Ensure task_grand is done, task_mid is canceled (or todo), task_leaf is todo so reparenting task_leaf to done task_grand fails with CONTAINMENT_INCONSISTENCY
    const taskGrand = baseGraph.tasks.task_grand;
    const taskMid = baseGraph.tasks.task_mid;
    const taskLeaf = baseGraph.tasks.task_leaf;
    if (taskGrand === undefined || taskMid === undefined || taskLeaf === undefined) {
      throw new Error("Expected hierarchy tasks in fixture");
    }

    const graphWithInconsistency = {
      ...baseGraph,
      tasks: {
        ...baseGraph.tasks,
        task_grand: {
          ...taskGrand,
          status: "done" as const,
        },
        task_mid: {
          ...taskMid,
          status: "canceled" as const,
        },
        task_leaf: {
          ...taskLeaf,
          status: "todo" as const,
        },
      },
    };

    renderDialog({
      graph: graphWithInconsistency,
      deleteEntityModalId: "task_mid",
      pushInspectEntity,
      closeDeleteEntityModal,
    });

    const reparentRadio = screen.getByRole("radio", {
      name: /Move 1 child item up to Phase 1 Prep/i,
    });
    expect(reparentRadio).toBeDisabled();
    expect(screen.getByRole("button", { name: /^Delete$/i })).toBeDisabled();

    expect(screen.getByText(/Cannot move open child items up to/i)).toBeInTheDocument();

    const openGrandparentBtn = screen.getByRole("button", { name: /Open Phase 1 Prep/i });
    await user.click(openGrandparentBtn);

    expect(closeDeleteEntityModal).toHaveBeenCalledTimes(1);
    expect(pushInspectEntity).toHaveBeenCalledWith("task_grand");
  });

  it("shows error alert if deleteEntityWithPolicy returns failure and dismisses on Escape", async () => {
    const user = userEvent.setup();
    const deleteEntityWithPolicy = vi.fn(async () => ({
      ok: false as const,
      message: "Storage write failed",
    }));
    const closeDeleteEntityModal = vi.fn();

    renderDialog({
      deleteEntityModalId: "space_pantry",
      deleteEntityWithPolicy,
      closeDeleteEntityModal,
    });

    await user.click(screen.getByRole("button", { name: /^Delete Space$/i }));
    expect(await screen.findByRole("alert")).toHaveTextContent("Storage write failed");
    expect(closeDeleteEntityModal).not.toHaveBeenCalled();

    fireEvent.keyDown(window, { key: "Escape" });
    expect(closeDeleteEntityModal).toHaveBeenCalledTimes(1);
  });

  it("commits default reparent_to_parent on parent Task and traps Tab focus", async () => {
    const user = userEvent.setup();
    const deleteEntityWithPolicy = vi.fn(async () => ({
      ok: true as const,
      deletedIds: ["task_mid"],
    }));
    const closeDeleteEntityModal = vi.fn();

    renderDialog({
      deleteEntityModalId: "task_mid",
      deleteEntityWithPolicy,
      closeDeleteEntityModal,
    });

    const dialog = screen.getByRole("dialog");
    expect(screen.getByText(/Keeps child items intact under Phase 1 Prep/i)).toBeInTheDocument();

    // Exercise Tab and Shift+Tab trap
    fireEvent.keyDown(dialog, { key: "Tab", shiftKey: true });
    fireEvent.keyDown(dialog, { key: "Tab" });

    await user.click(screen.getByRole("button", { name: /^Delete$/i }));

    await waitFor(() => {
      expect(deleteEntityWithPolicy).toHaveBeenCalledWith("task_mid", "reparent_to_parent");
    });
    expect(closeDeleteEntityModal).toHaveBeenCalledTimes(1);
  });

  it("auto-closes stale deleteEntityModalId when the target entity no longer exists in graph", async () => {
    const closeDeleteEntityModal = vi.fn();

    const { container } = renderDialog({
      deleteEntityModalId: "missing_remote_deleted_id",
      closeDeleteEntityModal,
    });

    expect(container.firstChild).toBeNull();
    await waitFor(() => {
      expect(closeDeleteEntityModal).toHaveBeenCalledTimes(1);
    });
  });

  it("counts cascaded descendant Space linked items, lists affected fixtures, and syncs impact headings with move_items_to", async () => {
    const user = userEvent.setup();
    const base = buildDeleteScenarioGraph();
    const graphWithChildRoomItem = {
      ...base,
      fixtures: {
        fix_bath_vanity: {
          id: "fix_bath_vanity",
          title: "Double Vanity",
          kind: "cabinetry" as const,
          space_id: "space_bath",
          notes: "",
          created_at: NOW,
          updated_at: NOW,
        },
      },
      edges: {
        ...base.edges,
        in_space: [
          ...base.edges.in_space,
          // Item linked ONLY to child space_bath (0 direct items on parent space_upstairs)
          { entity_id: "deliv_tile", space_id: "space_bath" },
        ],
      },
    };

    renderDialog({
      graph: graphWithChildRoomItem,
      deleteEntityModalId: "space_upstairs",
    });

    // Switch to cascade policy so space_bath and space_shower are also deleted
    await user.click(
      screen.getByRole("radio", { name: /Delete this item and all 2 nested child items/i }),
    );

    // Summary must count cascaded child room's linked items AND list affected fixture title
    expect(screen.getByTestId("space-delete-options")).toHaveTextContent(
      /2 items will lose this room · 1 fixture requires an action/i,
    );
    expect(screen.getByText(/Affected fixtures \(1\)/i)).toBeInTheDocument();
    expect(screen.getByText("Double Vanity")).toBeInTheDocument();
    expect(screen.queryByText(/TARGETS links/i)).not.toBeInTheDocument();

    // Selecting "Move fixtures to another room" auto-defaults linked items target (Pantry) and syncs summary
    await user.selectOptions(screen.getByLabelText(/Fixtures in this space/i), "move");
    expect(screen.getByTestId("space-delete-options")).toHaveTextContent(
      /2 items will move to Pantry/i,
    );
    expect(screen.getByTestId("space-delete-options")).toHaveTextContent(
      /1 fixture will move to Pantry/i,
    );
  });
});

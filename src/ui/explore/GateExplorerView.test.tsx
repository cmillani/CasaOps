import { fireEvent, render, screen, within } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import {
  buildTestGraph,
  DEFAULT_TODAY,
  makeContact,
  makeDeliverable,
  makeGate,
  makeTask,
} from "../../test/domainFixtures";
import { createMockAppContext } from "../../test/uiTestHelpers";
import { CasaOpsAppContext, type CasaOpsAppContextValue } from "../state/context";
import { GateExplorerView } from "./GateExplorerView";

function requireItem<T>(items: readonly T[], index: number): T {
  const value = items[index];
  if (value === undefined) {
    throw new Error(`Expected item at index ${index}`);
  }
  return value;
}

function renderGates(overrides: Partial<CasaOpsAppContextValue> = {}) {
  const ctx = createMockAppContext(overrides);
  const view = render(
    <CasaOpsAppContext.Provider value={ctx}>
      <GateExplorerView />
    </CasaOpsAppContext.Provider>,
  );
  return { ctx, ...view };
}

describe("GateExplorerView", () => {
  it("renders onboarding empty state when household is empty and perspective empty state otherwise", () => {
    const openCapture = vi.fn();
    const openImportModal = vi.fn();
    const loadSampleHousehold = vi.fn(async () => true);

    const { rerender } = renderGates({
      isEmpty: true,
      openCapture,
      openImportModal,
      loadSampleHousehold,
    });

    expect(screen.getByText(/No gates added yet/i)).toBeInTheDocument();
    fireEvent.click(requireItem(screen.getAllByRole("button", { name: /\+ New Gate/i }), 0));
    expect(openCapture).toHaveBeenCalledWith({ initialEntityType: "gate" });

    fireEvent.click(screen.getByRole("button", { name: /Import JSON Backup/i }));
    expect(openImportModal).toHaveBeenCalledTimes(1);

    fireEvent.click(screen.getByRole("button", { name: /Load Sample Household/i }));
    expect(loadSampleHousehold).toHaveBeenCalledTimes(1);

    // Household has other entities, 0 gates
    const nonEmptyCtx = createMockAppContext({
      graph: buildTestGraph({ tasks: [makeTask("T1", { title: "Task 1" })] }),
      isEmpty: false,
    });
    rerender(
      <CasaOpsAppContext.Provider value={nonEmptyCtx}>
        <GateExplorerView />
      </CasaOpsAppContext.Provider>,
    );
    expect(screen.getByText(/No gates added yet/i)).toBeInTheDocument();
    expect(
      screen.queryByRole("button", { name: /Load Sample Household/i }),
    ).not.toBeInTheDocument();
  });

  it("keeps unlocked sub-gates inside locked umbrella parent and partitions unlocked roots into collapsed section", () => {
    const graph = buildTestGraph({
      gates: [
        makeGate("G_UMBRELLA", { title: "Architectural Plan", status: "locked" }),
        makeGate("G_SUB_UNLOCKED", {
          title: "Kitchen Plan",
          status: "unlocked",
          parent_id: "G_UMBRELLA",
        }),
        makeGate("G_SUB_LOCKED", {
          title: "Bath Plan",
          status: "locked",
          parent_id: "G_UMBRELLA",
        }),
        makeGate("G_ROOT_UNLOCKED", { title: "Property Keys", status: "unlocked" }),
      ],
    });
    const updateExploreSession = vi.fn();

    renderGates({ graph, updateExploreSession });

    // Umbrella and BOTH sub-gates are rendered in Active section
    const activeSection = screen.getByRole("region", { name: /Active Gates/i });
    expect(within(activeSection).getByText("Architectural Plan")).toBeInTheDocument();
    expect(within(activeSection).getByText("Bath Plan")).toBeInTheDocument();
    expect(within(activeSection).getByText("Kitchen Plan")).toBeInTheDocument();
    expect(within(activeSection).getByText("1 of 2 sub-gates unlocked")).toBeInTheDocument();

    // Unlocked root gate is collapsed by default
    expect(screen.queryByText("Property Keys")).not.toBeInTheDocument();
    const unlockedToggle = screen.getByRole("button", { name: /Unlocked \(1\)/i });
    expect(unlockedToggle).toHaveAttribute("aria-expanded", "false");

    fireEvent.click(unlockedToggle);
    expect(updateExploreSession).toHaveBeenCalledTimes(1);
    const next = requireItem(
      requireItem(updateExploreSession.mock.calls, 0),
      0,
    )(createMockAppContext().exploreSession);
    expect(next.resolvedSectionExpanded.gates).toBe(true);
  });

  it("orders gates deterministically: Ready to Unlock -> Locked (priority, blast radius, unlock date, title, id) -> Unlocked sub-gates", () => {
    const graph = buildTestGraph({
      gates: [
        // Umbrella with 1 unlocked sub-gate (so umbrella is ready to unlock!)
        makeGate("G_READY_UMBRELLA", {
          title: "Zeta Umbrella",
          status: "locked",
          priority: "P3",
        }),
        makeGate("G_READY_SUB", {
          title: "Done Phase",
          status: "unlocked",
          parent_id: "G_READY_UMBRELLA",
        }),
        // Locked gates with different priorities, blast radius, unlock dates
        makeGate("G_P1_SMALL", { title: "P1 Small", status: "locked", priority: "P1" }),
        makeGate("G_P1_BIG", { title: "P1 Big", status: "locked", priority: "P1" }),
        makeGate("G_P2_LATER", {
          title: "Beta Date",
          status: "locked",
          priority: "P2",
          unlock_date: "2026-06-01",
        }),
        makeGate("G_P2_SOONER", {
          title: "Alpha Date",
          status: "locked",
          priority: "P2",
          unlock_date: "2026-05-01",
        }),
      ],
      deliverables: [
        makeDeliverable("D1", { title: "Item 1" }),
        makeDeliverable("D2", { title: "Item 2" }),
      ],
      edges: {
        depends_on: [
          { from_id: "D1", to_id: "G_P1_BIG" },
          { from_id: "D2", to_id: "G_P1_BIG" },
        ],
      },
    });

    renderGates({ graph, today: DEFAULT_TODAY });

    const activeSection = screen.getByRole("region", { name: /Active Gates/i });
    const rootItems = within(activeSection)
      .getAllByRole("listitem")
      .filter((el) => el.getAttribute("data-depth") === "0");
    const ids = rootItems.map((el) => el.getAttribute("data-gate-id"));

    expect(ids).toEqual([
      "G_READY_UMBRELLA",
      "G_P1_BIG",
      "G_P1_SMALL",
      "G_P2_SOONER",
      "G_P2_LATER",
    ]);
  });

  it("surfaces delegated advancing tasks (N=1 push stack, N>1 scroll target) with Turn and earliest overdue", () => {
    const graph = buildTestGraph({
      gates: [
        makeGate("G_SINGLE", {
          title: "Fiber Availability",
          status: "locked",
          follow_up_date: "2026-04-14",
        }),
        makeGate("G_MULTI", {
          title: "Permit Approval",
          status: "locked",
          follow_up_date: "2026-04-13",
        }),
      ],
      tasks: [
        makeTask("T_ONE", {
          title: "Call Fiber Provider",
          ball_in_court: "me",
          follow_up_date: "2026-04-12",
        }),
        makeTask("T_TWO_A", {
          title: "Submit Form",
          ball_in_court: "me",
          follow_up_date: "2026-04-14",
        }),
        makeTask("T_TWO_B", {
          title: "Wait for Inspector",
          ball_in_court: "external",
          follow_up_date: "2026-04-10",
        }),
      ],
      edges: {
        advances: [
          { task_id: "T_ONE", gate_id: "G_SINGLE" },
          { task_id: "T_TWO_A", gate_id: "G_MULTI" },
          { task_id: "T_TWO_B", gate_id: "G_MULTI" },
        ],
      },
    });

    const inspectEntity = vi.fn();
    const pushInspectEntity = vi.fn();
    renderGates({ graph, today: DEFAULT_TODAY, inspectEntity, pushInspectEntity });

    // Single delegated task: earliest overdue is T_ONE (Apr 12 vs Apr 15 -> 3d)
    const singleRow = screen.getByRole("listitem", { name: /Fiber Availability/i });
    const singlePill = within(singleRow).getByRole("button", {
      name: /Tracked via 1 active action/i,
    });
    expect(singlePill).toHaveTextContent(/My Turn/i);
    expect(singlePill).toHaveTextContent(/Overdue 3d/i);

    fireEvent.click(singlePill);
    expect(inspectEntity).toHaveBeenCalledWith("G_SINGLE");
    expect(pushInspectEntity).toHaveBeenCalledWith("T_ONE");

    // Multiple delegated tasks: My Turn + Waiting, earliest overdue is T_TWO_B (Apr 10 -> 5d)
    const multiRow = screen.getByRole("listitem", { name: /Permit Approval/i });
    const multiPill = within(multiRow).getByRole("button", {
      name: /Tracked via 2 active actions/i,
    });
    expect(multiPill).toHaveTextContent(/My Turn \+ Waiting/i);
    expect(multiPill).toHaveTextContent(/Overdue 5d/i);

    fireEvent.click(multiPill);
    expect(inspectEntity).toHaveBeenCalledWith("G_MULTI", "advances-actions");
  });

  it("surfaces blocked and paused advancing actions even when is_delegated is false", () => {
    const graph = buildTestGraph({
      gates: [
        makeGate("G_PARENT", { title: "Utility Hookup", status: "locked" }),
        makeGate("G_CHILD", {
          title: "Water Meter",
          status: "locked",
          parent_id: "G_PARENT",
        }),
        makeGate("G_PREREQ", { title: "Site Survey", status: "locked" }),
      ],
      tasks: [
        makeTask("T_PAUSED", { title: "File Meter Paperwork", status: "deferred" }),
        makeTask("T_BLOCKED", { title: "Schedule Inspection", status: "todo" }),
      ],
      edges: {
        advances: [
          { task_id: "T_PAUSED", gate_id: "G_PARENT" },
          { task_id: "T_BLOCKED", gate_id: "G_CHILD" },
        ],
        depends_on: [{ from_id: "T_BLOCKED", to_id: "G_PREREQ" }],
      },
    });

    const inspectEntity = vi.fn();
    const pushInspectEntity = vi.fn();
    renderGates({ graph, today: DEFAULT_TODAY, inspectEntity, pushInspectEntity });

    const childRow = screen.getByRole("listitem", { name: /Water Meter/i });
    // Inherits paused advancing task from G_PARENT AND has its own blocked advancing task
    const blockedCue = within(childRow).getByRole("button", {
      name: /1 advancing action blocked/i,
    });
    const pausedCue = within(childRow).getByRole("button", {
      name: /1 advancing action paused/i,
    });
    expect(blockedCue).toBeInTheDocument();
    expect(pausedCue).toBeInTheDocument();

    fireEvent.click(blockedCue);
    expect(inspectEntity).toHaveBeenCalledWith("G_CHILD");
    expect(pushInspectEntity).toHaveBeenCalledWith("T_BLOCKED");
  });

  it("supports Unlock, Unlock Early, and disabled Unlock with combined describeGateUnlockGuard copy", () => {
    const graph = buildTestGraph({
      gates: [
        makeGate("G_OPEN", {
          title: "Open Gate",
          status: "locked",
          ball_in_court: "external",
        }),
        makeGate("G_FUTURE", {
          title: "Closing Date",
          status: "locked",
          unlock_date: "2026-05-01",
        }),
        makeGate("G_GUARDED", { title: "Combined Guard Gate", status: "locked" }),
        makeGate("G_GUARDED_SUB", {
          title: "Sub Gate 1",
          status: "locked",
          parent_id: "G_GUARDED",
        }),
      ],
      contacts: [makeContact("C_VENDOR", { name: "Inspector Lee" })],
      deliverables: [makeDeliverable("D_DOWN", { title: "Kitchen Remodel", priority: "P0" })],
      edges: {
        depends_on: [
          { from_id: "G_GUARDED", to_id: "G_OPEN" },
          { from_id: "D_DOWN", to_id: "G_OPEN" },
        ],
        has_contact: [{ entity_id: "G_OPEN", contact_id: "C_VENDOR", role: null }],
      },
    });

    const completeOrUnlock = vi.fn(async () => true);
    const inspectEntity = vi.fn();
    renderGates({ graph, today: DEFAULT_TODAY, completeOrUnlock, inspectEntity });

    // Eligible unblocked gate -> Unlock + Waiting on External + P0 · raised + Holds 2 items + Contact chip
    const openRow = screen.getByRole("listitem", { name: /Open Gate/i });
    expect(within(openRow).getByText("Waiting on External")).toBeInTheDocument();
    expect(within(openRow).getByText("P0 · raised")).toBeInTheDocument();
    expect(within(openRow).getByText(/Holds \d+ items/i)).toBeInTheDocument();

    fireEvent.click(within(openRow).getByRole("button", { name: /Inspector Lee/i }));
    expect(inspectEntity).toHaveBeenCalledWith("C_VENDOR");

    fireEvent.click(within(openRow).getByRole("button", { name: /^Unlock$/i }));
    expect(completeOrUnlock).toHaveBeenCalledWith("G_OPEN");

    // Date-only future gate -> Upcoming + Unlock Early
    const futureRow = screen.getByRole("listitem", { name: /Closing Date/i });
    expect(within(futureRow).getByText("Upcoming")).toBeInTheDocument();
    expect(within(futureRow).getByText(/In 16 days · May 1/i)).toBeInTheDocument();
    fireEvent.click(within(futureRow).getByRole("button", { name: /Unlock Early/i }));
    expect(completeOrUnlock).toHaveBeenCalledWith("G_FUTURE");

    // Ineligible gate with BOTH prerequisite AND locked sub-gate -> aria-disabled Unlock + combined guard
    const guardedRow = screen.getByRole("listitem", { name: /Combined Guard Gate/i });
    const disabledUnlock = within(guardedRow).getByRole("button", { name: /^Unlock$/i });
    expect(disabledUnlock).toHaveAttribute("aria-disabled", "true");
    expect(
      within(guardedRow).getByText(
        /Cannot unlock yet: waiting on 1 open prerequisite and 1 locked sub-gate/i,
      ),
    ).toBeInTheDocument();

    const prevCallCount = completeOrUnlock.mock.calls.length;
    fireEvent.click(disabledUnlock);
    expect(completeOrUnlock).toHaveBeenCalledTimes(prevCallCount);
  });

  it("supports umbrella collapse/expand, expanded Unlocked section, all-unlocked calm note, and row inspection", () => {
    const graph = buildTestGraph({
      gates: [
        makeGate("G_UNLOCKED_ROOT", { title: "Keys Received", status: "unlocked" }),
        makeGate("G_UNLOCKED_SUB", {
          title: "Garage Fob",
          status: "unlocked",
          parent_id: "G_UNLOCKED_ROOT",
        }),
      ],
    });
    const baseSession = createMockAppContext().exploreSession;
    const updateExploreSession = vi.fn();
    const inspectEntity = vi.fn();

    renderGates({
      graph,
      exploreSession: {
        ...baseSession,
        resolvedSectionExpanded: {
          ...baseSession.resolvedSectionExpanded,
          gates: true,
        },
      },
      updateExploreSession,
      inspectEntity,
    });

    expect(screen.getByText("All gates are currently unlocked.")).toBeInTheDocument();
    expect(screen.getByText("Keys Received")).toBeInTheDocument();
    expect(screen.getByText("Garage Fob")).toBeInTheDocument();

    // Collapse umbrella gate via chevron
    fireEvent.click(screen.getByRole("button", { name: /Collapse Keys Received/i }));
    const collapsed = requireItem(requireItem(updateExploreSession.mock.calls, 0), 0)(baseSession);
    expect(collapsed.collapsedGateIds).toEqual(["G_UNLOCKED_ROOT"]);

    // Collapse all button
    fireEvent.click(screen.getByRole("button", { name: /Collapse all/i }));
    const collapsedAll = requireItem(
      requireItem(updateExploreSession.mock.calls, 1),
      0,
    )(baseSession);
    expect(collapsedAll.collapsedGateIds).toEqual(["G_UNLOCKED_ROOT"]);

    // Clicking row body opens Gate Detail
    fireEvent.click(screen.getByRole("button", { name: /Open Keys Received/i }));
    expect(inspectEntity).toHaveBeenCalledWith("G_UNLOCKED_ROOT");
  });
});

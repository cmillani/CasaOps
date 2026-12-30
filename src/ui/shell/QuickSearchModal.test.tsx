import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  type CasaOpsGraph,
  createEmptyGraph,
  deriveGraphState,
  type EntityId,
  type Task,
} from "../../domain";
import { DEFAULT_NOW, DEFAULT_TODAY } from "../../test/domainFixtures";
import { createMockAppContext } from "../../test/uiTestHelpers";
import { CasaOpsAppContext, type CasaOpsAppContextValue } from "../state/context";
import { getRecentlyResolvedItems, QuickSearchModal, rankSearchResults } from "./QuickSearchModal";

function buildSearchGraph(): CasaOpsGraph {
  const base = createEmptyGraph();
  const spaces: CasaOpsGraph["spaces"] = {
    space_bath_1: {
      id: "space_bath_1",
      title: "Bath 1",
      description: "Main upstairs bathroom renovation",
      parent_id: null,
      created_at: DEFAULT_NOW,
      updated_at: DEFAULT_NOW,
    },
    space_kitchen: {
      id: "space_kitchen",
      title: "Kitchen",
      description: "Galley layout with copper piping",
      parent_id: null,
      created_at: DEFAULT_NOW,
      updated_at: DEFAULT_NOW,
    },
  };

  const contacts: CasaOpsGraph["contacts"] = {
    contact_plumber: {
      id: "contact_plumber",
      name: "Alex Rivera",
      role_or_trade: "Bath 1 Tile Specialist",
      phone: "+15550101",
      email: "alex@example.test",
      notes: "Preferred vendor for copper piping work",
      created_at: DEFAULT_NOW,
      updated_at: DEFAULT_NOW,
    },
  };

  const bundles: CasaOpsGraph["bundles"] = {
    bundle_bath: {
      id: "bundle_bath",
      title: "Bath 1 Hardware Combo",
      kind: "work_window",
      description: "Fixtures order",
      notes: "Includes matte brass valves",
      created_at: DEFAULT_NOW,
      updated_at: DEFAULT_NOW,
    },
  };

  const deliverables: CasaOpsGraph["deliverables"] = {
    deliv_mirror: {
      id: "deliv_mirror",
      title: "Bath 1 Vanity Wall",
      description: "Finished mirror and sconces",
      status: "planned",
      priority: "P1",
      created_at: DEFAULT_NOW,
      updated_at: DEFAULT_NOW,
    },
    deliv_done: {
      id: "deliv_done",
      title: "Demo Complete",
      description: "",
      status: "done",
      priority: "P2",
      created_at: DEFAULT_NOW,
      updated_at: "2026-04-12T10:00:00Z",
    },
  };

  const gates: CasaOpsGraph["gates"] = {
    gate_permit: {
      id: "gate_permit",
      parent_id: null,
      title: "Bath 1 Inspection",
      description: "City rough-in check",
      status: "locked",
      ball_in_court: "external",
      unlock_date: null,
      follow_up_date: null,
      priority: "P0",
      created_at: DEFAULT_NOW,
      updated_at: DEFAULT_NOW,
    },
    gate_unlocked: {
      id: "gate_unlocked",
      parent_id: null,
      title: "HOA Approval",
      description: "",
      status: "unlocked",
      ball_in_court: "none",
      unlock_date: null,
      follow_up_date: null,
      priority: "P1",
      created_at: DEFAULT_NOW,
      updated_at: "2026-04-13T09:00:00Z",
    },
  };

  const tasks: CasaOpsGraph["tasks"] = {
    task_mirror: {
      id: "task_mirror",
      parent_id: null,
      title: "Bath 1 — Install Mirror",
      description: "Mount over vanity",
      status: "todo",
      execution_type: "diy",
      ball_in_court: "me",
      priority: "P1",
      follow_up_date: null,
      scheduled_date: null,
      recurrence: null,
      created_at: DEFAULT_NOW,
      updated_at: DEFAULT_NOW,
    },
    task_exact_match: {
      id: "task_exact_match",
      parent_id: null,
      title: "Bath 1",
      description: "Task with exact same title as space",
      status: "todo",
      execution_type: "diy",
      ball_in_court: "me",
      priority: "P2",
      follow_up_date: null,
      scheduled_date: null,
      recurrence: null,
      created_at: DEFAULT_NOW,
      updated_at: DEFAULT_NOW,
    },
    task_canceled: {
      id: "task_canceled",
      parent_id: null,
      title: "Order Brass Towel Bar",
      description: "Matte brass finish",
      status: "canceled",
      execution_type: "purchase",
      ball_in_court: "me",
      priority: "P3",
      follow_up_date: null,
      scheduled_date: null,
      recurrence: null,
      created_at: DEFAULT_NOW,
      updated_at: "2026-04-14T15:30:00Z",
    },
  };

  return {
    ...base,
    spaces,
    contacts,
    bundles,
    deliverables,
    gates,
    tasks,
  };
}

function renderQuickSearch(overrides: Partial<CasaOpsAppContextValue> = {}) {
  const ctx = createMockAppContext({
    quickSearchOpen: true,
    ...overrides,
  });
  const utils = render(
    <CasaOpsAppContext.Provider value={ctx}>
      <QuickSearchModal />
    </CasaOpsAppContext.Provider>,
  );
  return { ctx, ...utils };
}

afterEach(() => {
  cleanup();
});

describe("rankSearchResults", () => {
  it("returns empty array for empty or whitespace query", () => {
    const graph = buildSearchGraph();
    const derived = deriveGraphState(graph, DEFAULT_TODAY);
    expect(derived.ok).toBe(true);
    if (!derived.ok) return;

    expect(rankSearchResults("", graph, derived.value)).toEqual([]);
    expect(rankSearchResults("   ", graph, derived.value)).toEqual([]);
  });

  it("ranks exact Space/Contact/Bundle ahead of exact Task, and prefix Space/Contact/Bundle ahead of prefix Tasks", () => {
    const graph = buildSearchGraph();
    const derived = deriveGraphState(graph, DEFAULT_TODAY);
    expect(derived.ok).toBe(true);
    if (!derived.ok) return;

    const results = rankSearchResults("Bath 1", graph, derived.value);
    const ids = results.map((item) => item.id);

    // Tier 1 exact: Space before Task
    expect(ids[0]).toBe("space_bath_1");
    expect(ids[1]).toBe("task_exact_match");
    // Tier 2 prefix: Contact (role_or_trade) and Bundle before Deliverable, Gate, Task
    expect(ids.indexOf("contact_plumber")).toBeLessThan(ids.indexOf("deliv_mirror"));
    expect(ids.indexOf("bundle_bath")).toBeLessThan(ids.indexOf("task_mirror"));
    expect(ids.indexOf("deliv_mirror")).toBeLessThan(ids.indexOf("gate_permit"));
    expect(ids.indexOf("gate_permit")).toBeLessThan(ids.indexOf("task_mirror"));
  });

  it("searches across all 6 entity types including resolved items and description/notes", () => {
    const graph = buildSearchGraph();
    const derived = deriveGraphState(graph, DEFAULT_TODAY);
    expect(derived.ok).toBe(true);
    if (!derived.ok) return;

    const brassResults = rankSearchResults("brass", graph, derived.value);
    expect(brassResults.map((r) => r.id)).toEqual(["task_canceled", "bundle_bath"]);
    expect(brassResults[0]?.isResolved).toBe(true);
    expect(brassResults[0]?.statusLabel).toBe("Canceled");

    const copperResults = rankSearchResults("copper piping", graph, derived.value);
    expect(copperResults.map((r) => r.id)).toEqual(["contact_plumber", "space_kitchen"]);
  });

  it("caps results at 25 with deterministic title and id tie-breaking", () => {
    const base = createEmptyGraph();
    const tasks: Record<EntityId, Task> = {};
    for (let i = 30; i >= 1; i -= 1) {
      const id = `task_${String(i).padStart(2, "0")}`;
      tasks[id] = {
        id,
        parent_id: null,
        title: "Paint Trim",
        description: "",
        status: "todo",
        execution_type: "diy",
        ball_in_court: "me",
        priority: "P2",
        follow_up_date: null,
        scheduled_date: null,
        recurrence: null,
        created_at: DEFAULT_NOW,
        updated_at: DEFAULT_NOW,
      };
    }
    const graph: CasaOpsGraph = { ...base, tasks };
    const derived = deriveGraphState(graph, DEFAULT_TODAY);
    expect(derived.ok).toBe(true);
    if (!derived.ok) return;

    const results = rankSearchResults("Paint", graph, derived.value);
    expect(results).toHaveLength(25);
    expect(results[0]?.id).toBe("task_01");
    expect(results[24]?.id).toBe("task_25");
  });
});

describe("getRecentlyResolvedItems", () => {
  it("returns top 8 resolved items sorted by descending UTC timestamp then ascending id", () => {
    const base = createEmptyGraph();
    const tasks: Record<EntityId, Task> = {
      task_b: {
        id: "task_b",
        parent_id: null,
        title: "Same Time B",
        description: "",
        status: "done",
        execution_type: "diy",
        ball_in_court: "me",
        priority: "P2",
        follow_up_date: null,
        scheduled_date: null,
        recurrence: null,
        created_at: DEFAULT_NOW,
        updated_at: "2026-04-15T12:00:00Z",
      },
      task_a: {
        id: "task_a",
        parent_id: null,
        title: "Same Time A",
        description: "",
        status: "canceled",
        execution_type: "diy",
        ball_in_court: "me",
        priority: "P2",
        follow_up_date: null,
        scheduled_date: null,
        recurrence: null,
        created_at: DEFAULT_NOW,
        updated_at: "2026-04-15T14:00:00+02:00",
      },
      task_open: {
        id: "task_open",
        parent_id: null,
        title: "Still Open",
        description: "",
        status: "todo",
        execution_type: "diy",
        ball_in_court: "me",
        priority: "P2",
        follow_up_date: null,
        scheduled_date: null,
        recurrence: null,
        created_at: DEFAULT_NOW,
        updated_at: "2026-04-16T00:00:00Z",
      },
    };
    for (let i = 1; i <= 8; i += 1) {
      const id = `task_old_${i}`;
      tasks[id] = {
        id,
        parent_id: null,
        title: `Older ${i}`,
        description: "",
        status: "done",
        execution_type: "diy",
        ball_in_court: "me",
        priority: "P2",
        follow_up_date: null,
        scheduled_date: null,
        recurrence: null,
        created_at: DEFAULT_NOW,
        updated_at: `2026-04-0${i}T10:00:00Z`,
      };
    }

    const graph: CasaOpsGraph = {
      ...base,
      tasks,
      gates: {
        gate_latest: {
          id: "gate_latest",
          parent_id: null,
          title: "Latest Gate",
          description: "",
          status: "unlocked",
          ball_in_court: "none",
          unlock_date: null,
          follow_up_date: null,
          priority: "P1",
          created_at: DEFAULT_NOW,
          updated_at: "2026-04-16T08:00:00Z",
        },
      },
    };

    const recent = getRecentlyResolvedItems(graph);
    expect(recent).toHaveLength(8);
    expect(recent[0]?.id).toBe("gate_latest");
    expect(recent[0]?.statusLabel).toBe("Unlocked");
    expect(recent[1]?.id).toBe("task_a");
    expect(recent[2]?.id).toBe("task_b");
    expect(recent.some((item) => item.id === "task_open")).toBe(false);
  });
});

describe("QuickSearchModal", () => {
  it("renders nothing when closed", () => {
    const { container } = renderQuickSearch({ quickSearchOpen: false });
    expect(container.firstChild).toBeNull();
  });

  it("shows segment shortcuts and Recently Completed & Canceled with 1-tap Reopen on empty query", async () => {
    const user = userEvent.setup();
    const graph = buildSearchGraph();
    const reopenEntity = vi.fn(async () => true);
    const navigateFocusSegment = vi.fn();
    const closeQuickSearch = vi.fn();

    renderQuickSearch({
      graph,
      reopenEntity,
      navigateFocusSegment,
      closeQuickSearch,
    });

    expect(screen.getByRole("dialog", { name: /quick search/i })).toBeTruthy();
    expect(screen.getByText(/Recently Completed & Canceled/i)).toBeTruthy();
    expect(
      screen.getByText(
        /Type to search rooms, tasks, deliverables, gates, vendor combos, or contacts/i,
      ),
    ).toBeTruthy();

    const reopenBtn = screen.getByRole("button", { name: /Reopen Order Brass Towel Bar/i });
    await user.click(reopenBtn);
    expect(reopenEntity).toHaveBeenCalledWith("task_canceled");

    await user.click(screen.getByRole("button", { name: /Go to Waiting/i }));
    expect(navigateFocusSegment).toHaveBeenCalledWith("waiting");
    expect(closeQuickSearch).toHaveBeenCalled();
  });

  it("supports keyboard navigation (ArrowDown, Enter, Escape) and inspects selected result", async () => {
    const user = userEvent.setup();
    const graph = buildSearchGraph();
    const inspectEntity = vi.fn();
    const closeQuickSearch = vi.fn();

    renderQuickSearch({
      graph,
      inspectEntity,
      closeQuickSearch,
    });

    const input = screen.getByRole("combobox", { name: /search/i });
    await user.type(input, "Bath 1");

    const listbox = screen.getByRole("listbox");
    const options = within(listbox).getAllByRole("option");
    expect(options[0]?.textContent).toContain("Bath 1");

    await user.keyboard("{ArrowDown}{Enter}");
    expect(inspectEntity).toHaveBeenCalledWith("task_exact_match");
    expect(closeQuickSearch).toHaveBeenCalled();

    await user.keyboard("{Escape}");
    expect(closeQuickSearch).toHaveBeenCalledTimes(2);
  });

  it("handles empty search matches, ArrowUp wrap, direct click inspect, Reopen in results, and backdrop close", async () => {
    const user = userEvent.setup();
    const base = buildSearchGraph();
    const graph: CasaOpsGraph = {
      ...base,
      edges: {
        ...base.edges,
        in_space: [{ entity_id: "task_mirror", space_id: "space_bath_1" }],
        in_bundle: [{ entity_id: "task_mirror", bundle_id: "bundle_bath" }],
        depends_on: [{ from_id: "task_mirror", to_id: "gate_permit" }],
      },
    };
    const inspectEntity = vi.fn();
    const reopenEntity = vi.fn(async () => true);
    const closeQuickSearch = vi.fn();
    const navigateFocusSegment = vi.fn();

    renderQuickSearch({
      graph,
      inspectEntity,
      reopenEntity,
      closeQuickSearch,
      navigateFocusSegment,
      quickSearchOptions: { focusRecentlyCompleted: true },
    });

    // Test Do Now & Blocked segment jumps
    await user.click(screen.getByRole("button", { name: /Go to Do Now/i }));
    expect(navigateFocusSegment).toHaveBeenCalledWith("do-now");
    await user.click(screen.getByRole("button", { name: /Go to Blocked & Parked/i }));
    expect(navigateFocusSegment).toHaveBeenCalledWith("blocked");

    // Test no match state
    const input = screen.getByRole("combobox", { name: /search/i });
    await user.type(input, "zzzznonexistent");
    expect(screen.getByText(/No matching items found/i)).toBeTruthy();

    // Test Reopen directly on a resolved search result
    await user.clear(input);
    await user.type(input, "Order Brass");
    expect(screen.getByText(/Canceled/i)).toBeTruthy();
    await user.click(screen.getByRole("button", { name: /Reopen Order Brass Towel Bar/i }));
    expect(reopenEntity).toHaveBeenCalledWith("task_canceled");

    // Test blocked task status badge + ArrowUp wrap + click inspect
    await user.clear(input);
    await user.type(input, "Install Mirror");
    expect(screen.getByText(/Blocked/i)).toBeTruthy();
    await user.keyboard("{ArrowUp}");
    await user.click(screen.getByRole("button", { name: /Bath 1 — Install Mirror/i }));
    expect(inspectEntity).toHaveBeenCalledWith("task_mirror");

    // Backdrop click closes
    await user.click(screen.getByRole("button", { name: /Close Quick Search backdrop/i }));
    expect(closeQuickSearch).toHaveBeenCalled();
  });

  it("intercepts onPointerDown with preventDefault on shortcut and result buttons to prevent mobile keyboard blur", async () => {
    const graph = buildSearchGraph();
    renderQuickSearch({
      graph,
      inspectEntity: vi.fn(),
      reopenEntity: vi.fn(),
      closeQuickSearch: vi.fn(),
      navigateFocusSegment: vi.fn(),
    });

    const shortcutBtn = screen.getByRole("button", { name: /Go to Do Now/i });
    const pointerDownEvent = new MouseEvent("pointerdown", { cancelable: true, bubbles: true });
    shortcutBtn.dispatchEvent(pointerDownEvent);
    expect(pointerDownEvent.defaultPrevented).toBe(true);

    const input = screen.getByRole("combobox", { name: /search/i });
    fireEvent.change(input, { target: { value: "Bath 1" } });

    const resultBtn = screen.getByRole("button", { name: /Bath 1 Vanity Wall/i });
    const resultPointerDown = new MouseEvent("pointerdown", { cancelable: true, bubbles: true });
    resultBtn.dispatchEvent(resultPointerDown);
    expect(resultPointerDown.defaultPrevented).toBe(true);
  });
});

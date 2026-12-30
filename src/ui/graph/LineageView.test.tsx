import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  type Bundle,
  type CasaOpsGraph,
  type Contact,
  createEmptyGraph,
  type Deliverable,
  type DerivedGraphState,
  deriveGraphState,
  type Gate,
  type IsoDate,
  type Space,
  type Task,
} from "../../domain";
import tokensCss from "../styles/tokens.css?raw";
import { getTopBottlenecks } from "./focus";
import { LineageView, type LineageViewProps } from "./LineageView";
import lineageViewCss from "./LineageView.module.css?raw";
import lineageViewSource from "./LineageView.tsx?raw";
import type { GraphFilterState } from "./types";

const TODAY: IsoDate = "2026-10-03";
const CREATED_AT = "2026-10-01T10:00:00Z";

function createDefaultFilters(overrides: Partial<GraphFilterState> = {}): GraphFilterState {
  return {
    spaceIds: [],
    bundleIds: [],
    gateIds: [],
    contactIds: [],
    showDeferred: false,
    showResolved: false,
    showStandalone: null,
    highlightBottlenecks: false,
    ...overrides,
  };
}

function mustDerive(graph: CasaOpsGraph, today: IsoDate = TODAY): DerivedGraphState {
  const result = deriveGraphState(graph, today);
  if (!result.ok) {
    throw new Error(`Expected valid graph, got: ${result.error.code} — ${result.error.message}`);
  }
  return result.value;
}

function makeSpace(id: string, title: string, parent_id: string | null = null): Space {
  return {
    id,
    title,
    parent_id,
    description: "",
    created_at: CREATED_AT,
    updated_at: CREATED_AT,
  };
}

function makeBundle(id: string, title: string): Bundle {
  return {
    id,
    title,
    kind: "work_window",
    description: "",
    notes: "",
    created_at: CREATED_AT,
    updated_at: CREATED_AT,
  };
}

function makeContact(id: string, name: string, role_or_trade = "Contractor"): Contact {
  return {
    id,
    name,
    role_or_trade,
    phone: "",
    email: "",
    notes: "",
    created_at: CREATED_AT,
    updated_at: CREATED_AT,
  };
}

function makeTask(id: string, title: string, overrides: Partial<Task> = {}): Task {
  return {
    id,
    title,
    status: "todo",
    priority: "P2",
    execution_type: "diy",
    ball_in_court: "me",
    parent_id: null,
    follow_up_date: null,
    scheduled_date: null,
    recurrence: null,
    description: "",
    created_at: CREATED_AT,
    updated_at: CREATED_AT,
    ...overrides,
  };
}

function makeDeliverable(
  id: string,
  title: string,
  overrides: Partial<Deliverable> = {},
): Deliverable {
  return {
    id,
    title,
    status: "in_progress",
    priority: "P2",
    description: "",
    created_at: CREATED_AT,
    updated_at: CREATED_AT,
    ...overrides,
  };
}

function makeGate(id: string, title: string, overrides: Partial<Gate> = {}): Gate {
  return {
    id,
    title,
    status: "locked",
    priority: "P2",
    ball_in_court: "me",
    parent_id: null,
    unlock_date: null,
    follow_up_date: null,
    description: "",
    created_at: CREATED_AT,
    updated_at: CREATED_AT,
    ...overrides,
  };
}

function buildRichScenarioGraph(): CasaOpsGraph {
  const base = createEmptyGraph();
  return {
    ...base,
    spaces: {
      space_bath: makeSpace("space_bath", "Primary Bathroom"),
      space_kitchen: makeSpace("space_kitchen", "Kitchen"),
    },
    bundles: {
      bundle_glazing: makeBundle("bundle_glazing", "Glazing Package"),
      bundle_permit: makeBundle("bundle_permit", "Permit Pack"),
    },
    contacts: {
      contact_glazier: makeContact("contact_glazier", "Alex Rivera", "Glazing"),
      contact_inspector: makeContact("contact_inspector", "Jordan Lee", "Inspector"),
    },
    deliverables: {
      deliv_shower: makeDeliverable("deliv_shower", "Shower Enclosure", { priority: "P1" }),
      deliv_empty: makeDeliverable("deliv_empty", "Mirror Trim", { priority: "P3" }),
    },
    gates: {
      gate_date_only: makeGate("gate_date_only", "HOA Quiet Window", {
        ball_in_court: "none",
        unlock_date: "2026-10-15",
      }),
      gate_dual: makeGate("gate_dual", "Glazing Permit Approval", {
        priority: "P1",
        ball_in_court: "external",
        unlock_date: "2026-10-15",
      }),
      gate_external_wait: makeGate("gate_external_wait", "Inspector Site Signoff", {
        ball_in_court: "external",
        follow_up_date: "2026-10-20",
      }),
      gate_umbrella: makeGate("gate_umbrella", "Full Renovation Signoff", { priority: "P1" }),
      gate_sub_1: makeGate("gate_sub_1", "Plumbing Inspection", { parent_id: "gate_umbrella" }),
      gate_sub_2: makeGate("gate_sub_2", "Electrical Inspection", { parent_id: "gate_umbrella" }),
      gate_sub_done: makeGate("gate_sub_done", "Framing Inspection", {
        status: "unlocked",
        ball_in_court: "none",
        parent_id: "gate_umbrella",
      }),
    },
    tasks: {
      task_quotes: makeTask("task_quotes", "Request Glazing Quotes", {
        execution_type: "outreach",
      }),
      task_install_shower: makeTask("task_install_shower", "Install Shower Enclosure", {
        execution_type: "vendor",
      }),
      task_seal_glass: makeTask("task_seal_glass", "Seal Glass Edges", { priority: "P3" }),
      task_final_clean: makeTask("task_final_clean", "Final Deep Clean"),
      task_push_inspector: makeTask("task_push_inspector", "Call Inspector Office", {
        execution_type: "outreach",
      }),
      task_after_signoff: makeTask("task_after_signoff", "Close Out Permit", {
        execution_type: "coordination",
      }),
      task_parent: makeTask("task_parent", "Prep Kitchen Cabinets"),
      task_sub_a: makeTask("task_sub_a", "Measure Cabinet Openings", { parent_id: "task_parent" }),
      task_paused_blocker: makeTask("task_paused_blocker", "Order Brass Hardware", {
        execution_type: "purchase",
        status: "deferred",
      }),
      task_multi_blocked: makeTask("task_multi_blocked", "Mount Vanity Fixtures"),
      task_done: makeTask("task_done", "Clear Demo Debris", { status: "done" }),
      task_paused_idle: makeTask("task_paused_idle", "Research Patio Lights", {
        priority: "P3",
        execution_type: "discovery",
        status: "deferred",
      }),
    },
    edges: {
      depends_on: [
        { from_id: "deliv_shower", to_id: "task_quotes" },
        { from_id: "task_final_clean", to_id: "deliv_shower" },
        { from_id: "gate_dual", to_id: "task_quotes" },
        { from_id: "task_after_signoff", to_id: "gate_external_wait" },
        { from_id: "task_parent", to_id: "task_quotes" },
        { from_id: "task_multi_blocked", to_id: "task_quotes" },
        { from_id: "task_multi_blocked", to_id: "task_paused_blocker" },
        { from_id: "task_quotes", to_id: "task_done" },
      ],
      fulfills: [
        { task_id: "task_install_shower", deliverable_id: "deliv_shower" },
        { task_id: "task_seal_glass", deliverable_id: "deliv_shower" },
      ],
      advances: [{ task_id: "task_push_inspector", gate_id: "gate_external_wait" }],
      in_space: [
        { entity_id: "deliv_shower", space_id: "space_bath" },
        { entity_id: "task_multi_blocked", space_id: "space_bath" },
        { entity_id: "task_final_clean", space_id: "space_kitchen" },
        { entity_id: "task_parent", space_id: "space_kitchen" },
      ],
      in_bundle: [
        { entity_id: "deliv_shower", bundle_id: "bundle_glazing" },
        { entity_id: "task_quotes", bundle_id: "bundle_glazing" },
        { entity_id: "task_after_signoff", bundle_id: "bundle_permit" },
      ],
      has_contact: [
        { entity_id: "task_quotes", contact_id: "contact_glazier", role: "selected" },
        { entity_id: "gate_external_wait", contact_id: "contact_inspector", role: "selected" },
      ],
      targets: [],
    },
  };
}

function renderLineage(
  graph: CasaOpsGraph,
  overrides: Partial<LineageViewProps> = {},
): {
  readonly props: LineageViewProps;
  readonly derived: DerivedGraphState;
} {
  const derived = mustDerive(graph, TODAY);
  const bottlenecksAll = getTopBottlenecks(graph, derived, TODAY, {
    limit: 5,
    needsMyActionOnly: false,
  });
  const bottlenecksMine = getTopBottlenecks(graph, derived, TODAY, {
    limit: 5,
    needsMyActionOnly: true,
  });

  const props: LineageViewProps = {
    graph,
    derived,
    today: TODAY,
    focusId: null,
    graphFocusStack: [],
    filters: createDefaultFilters(),
    bottlenecksAll,
    bottlenecksMine,
    pinnedCompletedId: null,
    onPushFocus: vi.fn(),
    onPopFocus: vi.fn(),
    onSelectFocus: vi.fn(),
    onUpdateFilters: vi.fn(),
    onInspectEntity: vi.fn(),
    onSwitchToMap: vi.fn(),
    onUndoPinned: vi.fn(),
    onShowResolved: vi.fn(),
    onOpenCapture: vi.fn(),
    onBackToFocus: vi.fn(),
    ...overrides,
  };

  render(<LineageView {...props} />);
  return { props, derived };
}

afterEach(() => {
  cleanup();
});

describe("LineageView — Sticky 1-Row Bar & Display Sheet (AC-8)", () => {
  it("renders Focus…, Map, and Display controls, hides Back on empty stack, and toggles Display sheet", () => {
    const graph = buildRichScenarioGraph();
    const onSwitchToMap = vi.fn();
    const onUpdateFilters = vi.fn();

    renderLineage(graph, {
      focusId: "deliv_shower",
      graphFocusStack: ["deliv_shower"],
      onSwitchToMap,
      onUpdateFilters,
    });

    expect(screen.queryByRole("button", { name: /back/i })).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: /focus/i })).toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: /^map$/i }));
    expect(onSwitchToMap).toHaveBeenCalledTimes(1);

    const displayButton = screen.getByRole("button", { name: /display options/i });
    expect(displayButton).not.toHaveAttribute("data-active", "true");
    fireEvent.click(displayButton);

    const dialog = screen.getByRole("dialog", { name: /display options/i });
    const showResolvedToggle = within(dialog).getByRole("switch", { name: /show resolved/i });
    const showPausedToggle = within(dialog).getByRole("switch", { name: /show paused/i });
    expect(showResolvedToggle).toHaveAttribute("aria-checked", "false");
    expect(showPausedToggle).toHaveAttribute("aria-checked", "false");

    fireEvent.click(showResolvedToggle);
    expect(onUpdateFilters).toHaveBeenCalledTimes(1);
    const updater = onUpdateFilters.mock.calls[0]?.[0] as (
      prev: GraphFilterState,
    ) => GraphFilterState;
    expect(updater(createDefaultFilters()).showResolved).toBe(true);

    fireEvent.click(showPausedToggle);
    expect(onUpdateFilters).toHaveBeenCalledTimes(2);
    const updater2 = onUpdateFilters.mock.calls[1]?.[0] as (
      prev: GraphFilterState,
    ) => GraphFilterState;
    expect(updater2(createDefaultFilters()).showDeferred).toBe(true);

    fireEvent.keyDown(document, { key: "Escape" });
    expect(screen.queryByRole("dialog", { name: /display options/i })).not.toBeInTheDocument();
  });

  it("shows Back button when graphFocusStack has > 1 entries and marks Display dot active when non-default", () => {
    const graph = buildRichScenarioGraph();
    const onPopFocus = vi.fn();

    renderLineage(graph, {
      focusId: "deliv_shower",
      graphFocusStack: ["task_quotes", "deliv_shower"],
      filters: createDefaultFilters({ showResolved: true }),
      onPopFocus,
    });

    const backButton = screen.getByRole("button", { name: /back/i });
    fireEvent.click(backButton);
    expect(onPopFocus).toHaveBeenCalledTimes(1);

    const displayButton = screen.getByRole("button", { name: /display options/i });
    expect(displayButton).toHaveAttribute("data-active", "true");
  });
});

describe("LineageView — Smart Landing (AC-8)", () => {
  it("auto-centers on top bottleneck with context tag when focusId is null", () => {
    const graph = buildRichScenarioGraph();
    const { props } = renderLineage(graph, { focusId: null });

    expect(screen.getByText(/Top bottleneck · Tap Focus… to change/i)).toBeInTheDocument();
    expect(
      screen.getByRole("heading", { name: props.bottlenecksAll[0]?.title ?? "" }),
    ).toBeInTheDocument();
  });

  it("auto-centers on highest-priority active connected node when no bottlenecks exist", () => {
    const base = createEmptyGraph();
    const graph: CasaOpsGraph = {
      ...base,
      gates: {
        gate_wait: makeGate("gate_wait", "Season Start Date", {
          ball_in_court: "none",
          unlock_date: "2026-10-25",
        }),
      },
      tasks: {
        task_p0: makeTask("task_p0", "Install Roof Flashing", {
          priority: "P0",
          execution_type: "vendor",
        }),
      },
      edges: {
        ...base.edges,
        depends_on: [{ from_id: "task_p0", to_id: "gate_wait" }],
      },
    };

    renderLineage(graph, { focusId: null, bottlenecksAll: [], bottlenecksMine: [] });

    expect(
      screen.getByRole("heading", { name: /Install Roof Flashing|Season Start Date/i }),
    ).toBeInTheDocument();
  });

  it("renders 'No dependency chains yet' with picker when blockable nodes exist with 0 edges", () => {
    const base = createEmptyGraph();
    const graph: CasaOpsGraph = {
      ...base,
      tasks: {
        t1: makeTask("t1", "Paint Hallway"),
      },
    };
    const onSelectFocus = vi.fn();

    renderLineage(graph, { focusId: null, onSelectFocus });

    expect(screen.getByText(/No dependency chains yet/i)).toBeInTheDocument();
    expect(
      screen.getByText(/Open any item's Details & Links to add what blocks it/i),
    ).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: /Paint Hallway/i }));
    expect(onSelectFocus).toHaveBeenCalledWith("t1");
  });

  it("renders 'Nothing to trace yet' with Capture and Back to Focus buttons when 0 blockable nodes exist", () => {
    const graph = createEmptyGraph();
    const onOpenCapture = vi.fn();
    const onBackToFocus = vi.fn();

    renderLineage(graph, { focusId: null, onOpenCapture, onBackToFocus });

    expect(screen.getByText(/Nothing to trace yet/i)).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: /\+ Capture First Item/i }));
    expect(onOpenCapture).toHaveBeenCalledTimes(1);
    fireEvent.click(screen.getByRole("button", { name: /Back to Focus/i }));
    expect(onBackToFocus).toHaveBeenCalledTimes(1);
  });
});

describe("LineageView — Band 1 Above-the-Fold Guarantee & Blocking States (AC-8)", () => {
  it("shows slim 'Not blocked' pill when node has 0 blockers, 0 date waits, and 0 locked sub-gates", () => {
    const graph = buildRichScenarioGraph();
    renderLineage(graph, { focusId: "task_quotes" });

    expect(screen.getByText("Not blocked")).toBeInTheDocument();
  });

  it("shows calm 'Wait date · Oct 15 · In 12 days' pill on a date-only Gate", () => {
    const graph = buildRichScenarioGraph();
    renderLineage(graph, { focusId: "gate_date_only" });

    expect(screen.getByText(/Wait date · Oct 15 · In 12 days/i)).toBeInTheDocument();
  });

  it("shows 'Waiting on 2 sub-gates' pill on unblocked umbrella Gate and scrolls to Sub-gates", () => {
    const graph = buildRichScenarioGraph();
    const scrollSpy = vi.fn();
    Element.prototype.scrollIntoView = scrollSpy;

    renderLineage(graph, { focusId: "gate_umbrella" });

    const subGatePill = screen.getByRole("button", { name: /Waiting on 2 sub-gates/i });
    expect(subGatePill).toBeInTheDocument();
    fireEvent.click(subGatePill);
    expect(scrollSpy).toHaveBeenCalled();

    expect(screen.getByText(/Sub-gates \(3\)/i)).toBeInTheDocument();
    expect(screen.getByText("Plumbing Inspection")).toBeInTheDocument();
    expect(screen.getByText("Framing Inspection")).toBeInTheDocument();
  });

  it("shows single 1-hop direct operational blocker immediately with uniform 'Actionable now' cue", () => {
    const graph = buildRichScenarioGraph();
    const onPushFocus = vi.fn();

    renderLineage(graph, { focusId: "deliv_shower", onPushFocus });

    const band1 = screen.getByRole("region", { name: /blocked by/i });
    expect(within(band1).getByText("Request Glazing Quotes")).toBeInTheDocument();
    expect(within(band1).getByText("Actionable now")).toBeInTheDocument();

    fireEvent.click(within(band1).getByRole("button", { name: /Request Glazing Quotes/i }));
    expect(onPushFocus).toHaveBeenCalledWith("task_quotes");
  });

  it("starts collapsed for >= 2 blockers and reveals direct + paused-conflict blockers on expand", () => {
    const graph = buildRichScenarioGraph();
    const onPushFocus = vi.fn();

    renderLineage(graph, { focusId: "task_multi_blocked", onPushFocus });

    const band1 = screen.getByRole("region", { name: /blocked by/i });
    const toggleBtn = within(band1).getByRole("button", { name: /Blocked by 2/i });
    expect(toggleBtn).toHaveAttribute("aria-expanded", "false");
    expect(toggleBtn.textContent).toMatch(/Start with: Request Glazing Quotes \(Actionable now\)/i);

    expect(within(band1).queryByText("Order Brass Hardware")).not.toBeInTheDocument();

    fireEvent.click(toggleBtn);
    expect(toggleBtn).toHaveAttribute("aria-expanded", "true");
    expect(within(band1).getByText("Order Brass Hardware")).toBeInTheDocument();
    expect(within(band1).getByText(/Paused · Blocking 1/i)).toBeInTheDocument();
  });

  it("renders dual-blocked Gate collapsed by default with Wait date summary and reveals both operational blocker + calendar card on expand", () => {
    const graph = buildRichScenarioGraph();
    renderLineage(graph, { focusId: "gate_dual" });

    const band1 = screen.getByRole("region", { name: /blocked by/i });
    const toggleBtn = within(band1).getByRole("button", {
      name: /Blocked by 1 · Wait date Oct 15/i,
    });
    expect(toggleBtn).toHaveAttribute("aria-expanded", "false");

    fireEvent.click(toggleBtn);
    expect(within(band1).getByText("Request Glazing Quotes")).toBeInTheDocument();
    expect(within(band1).getByText(/Wait date · Oct 15 · In 12 days/i)).toBeInTheDocument();
  });

  it("renders Root blockers (Start here) and inherited Deliverable cause for inherited-blocked Task", () => {
    const graph = buildRichScenarioGraph();
    const onPushFocus = vi.fn();

    renderLineage(graph, { focusId: "task_install_shower", onPushFocus });

    const band1 = screen.getByRole("region", { name: /blocked by/i });
    const toggleBtn = within(band1).getByRole("button", { name: /Blocked by 1/i });
    expect(toggleBtn).toHaveAttribute("aria-expanded", "false");

    fireEvent.click(toggleBtn);
    expect(within(band1).getByText(/Root blockers \(Start here\)/i)).toBeInTheDocument();
    expect(within(band1).getByText("Request Glazing Quotes")).toBeInTheDocument();
    expect(within(band1).getByText("Actionable now")).toBeInTheDocument();
    expect(
      within(band1).getByText(/Blocked via Deliverable: Shower Enclosure/i),
    ).toBeInTheDocument();

    fireEvent.click(within(band1).getByRole("button", { name: /^Request Glazing Quotes/i }));
    expect(onPushFocus).toHaveBeenCalledWith("task_quotes");
  });

  it("renders inherited Parent Task cause and blocked umbrella Gate sub-gate jump chip", () => {
    const base = buildRichScenarioGraph();
    const graph: CasaOpsGraph = {
      ...base,
      edges: {
        ...base.edges,
        depends_on: [...base.edges.depends_on, { from_id: "gate_umbrella", to_id: "task_quotes" }],
      },
    };
    const derived = mustDerive(graph, TODAY);

    const { rerender } = render(
      <LineageView
        graph={graph}
        derived={derived}
        today={TODAY}
        focusId="task_sub_a"
        graphFocusStack={["task_sub_a"]}
        filters={createDefaultFilters()}
        bottlenecksAll={[]}
        bottlenecksMine={[]}
        pinnedCompletedId={null}
        onPushFocus={vi.fn()}
        onPopFocus={vi.fn()}
        onSelectFocus={vi.fn()}
        onUpdateFilters={vi.fn()}
        onInspectEntity={vi.fn()}
        onSwitchToMap={vi.fn()}
        onUndoPinned={vi.fn()}
        onShowResolved={vi.fn()}
        onOpenCapture={vi.fn()}
        onBackToFocus={vi.fn()}
      />,
    );

    const band1Task = screen.getByRole("region", { name: /blocked by/i });
    fireEvent.click(within(band1Task).getByRole("button", { name: /Blocked by 1/i }));
    expect(
      within(band1Task).getByText(/Blocked via Parent Task: Prep Kitchen Cabinets/i),
    ).toBeInTheDocument();

    rerender(
      <LineageView
        graph={graph}
        derived={derived}
        today={TODAY}
        focusId="gate_umbrella"
        graphFocusStack={["gate_umbrella"]}
        filters={createDefaultFilters()}
        bottlenecksAll={[]}
        bottlenecksMine={[]}
        pinnedCompletedId={null}
        onPushFocus={vi.fn()}
        onPopFocus={vi.fn()}
        onSelectFocus={vi.fn()}
        onUpdateFilters={vi.fn()}
        onInspectEntity={vi.fn()}
        onSwitchToMap={vi.fn()}
        onUndoPinned={vi.fn()}
        onShowResolved={vi.fn()}
        onOpenCapture={vi.fn()}
        onBackToFocus={vi.fn()}
      />,
    );

    const band1Gate = screen.getByRole("region", { name: /blocked by/i });
    expect(
      within(band1Gate).getByRole("button", { name: /Waiting on 2 sub-gates/i }),
    ).toBeInTheDocument();
  });
});

describe("LineageView — Band 2 Focused Card & Contextual Sub-Lists (AC-8)", () => {
  it("renders Deliverable card with Execution Steps, raised priority, blast radius, and Details & Links CTA", () => {
    const graph = buildRichScenarioGraph();
    const onInspectEntity = vi.fn();
    const onPushFocus = vi.fn();

    renderLineage(graph, {
      focusId: "deliv_shower",
      onInspectEntity,
      onPushFocus,
    });

    const center = screen.getByRole("region", { name: /focused item/i });
    expect(within(center).getByRole("heading", { name: "Shower Enclosure" })).toBeInTheDocument();
    expect(within(center).getByText(/Execution Steps \(2\)/i)).toBeInTheDocument();
    expect(within(center).getByText("Install Shower Enclosure")).toBeInTheDocument();
    expect(within(center).getByText("Seal Glass Edges")).toBeInTheDocument();

    fireEvent.click(within(center).getByRole("button", { name: /Details & Links/i }));
    expect(onInspectEntity).toHaveBeenCalledWith("deliv_shower");

    fireEvent.click(within(center).getByRole("button", { name: /Install Shower Enclosure/i }));
    expect(onPushFocus).toHaveBeenCalledWith("task_install_shower");
  });

  it("renders 'No execution steps yet' on a Deliverable with 0 FULFILLS tasks", () => {
    const graph = buildRichScenarioGraph();
    renderLineage(graph, { focusId: "deliv_empty" });

    expect(screen.getByText(/Execution Steps \(0\)/i)).toBeInTheDocument();
    expect(screen.getByText(/No execution steps yet/i)).toBeInTheDocument();
  });

  it("renders Gate Part of chip on child sub-gate and Actions Pushing This Gate on pushed gate", () => {
    const graph = buildRichScenarioGraph();
    const onPushFocus = vi.fn();

    renderLineage(graph, { focusId: "gate_sub_1", onPushFocus });
    const partOfBtn = screen.getByRole("button", { name: /Part of: Full Renovation Signoff/i });
    fireEvent.click(partOfBtn);
    expect(onPushFocus).toHaveBeenCalledWith("gate_umbrella");

    cleanup();
    renderLineage(graph, { focusId: "gate_external_wait", onPushFocus });
    expect(screen.getByText(/Actions Pushing This Gate \(1\)/i)).toBeInTheDocument();
    expect(screen.getByText(/Stays unblocked while Gate is locked/i)).toBeInTheDocument();
    expect(screen.getByText("Call Inspector Office")).toBeInTheDocument();
  });

  it("renders Task Subtasks, Delivers, Pushes, and Part of chips", () => {
    const graph = buildRichScenarioGraph();
    const onPushFocus = vi.fn();

    renderLineage(graph, { focusId: "task_parent", onPushFocus });
    expect(screen.getByText(/Subtasks \(1\)/i)).toBeInTheDocument();
    expect(screen.getByText("Measure Cabinet Openings")).toBeInTheDocument();

    cleanup();
    renderLineage(graph, { focusId: "task_sub_a", onPushFocus });
    fireEvent.click(screen.getByRole("button", { name: /Part of: Prep Kitchen Cabinets/i }));
    expect(onPushFocus).toHaveBeenCalledWith("task_parent");

    cleanup();
    renderLineage(graph, { focusId: "task_install_shower", onPushFocus });
    fireEvent.click(screen.getByRole("button", { name: /Delivers: Shower Enclosure/i }));
    expect(onPushFocus).toHaveBeenCalledWith("deliv_shower");

    cleanup();
    renderLineage(graph, { focusId: "task_push_inspector", onPushFocus });
    fireEvent.click(screen.getByRole("button", { name: /Pushes: Inspector Site Signoff/i }));
    expect(onPushFocus).toHaveBeenCalledWith("gate_external_wait");
  });

  it("renders Pinned Completed banner with Back to <Prev>, Undo, and Show resolved", () => {
    const graph = buildRichScenarioGraph();
    const onPopFocus = vi.fn();
    const onUndoPinned = vi.fn();
    const onShowResolved = vi.fn();

    renderLineage(graph, {
      focusId: "task_done",
      graphFocusStack: ["deliv_shower", "task_done"],
      pinnedCompletedId: "task_done",
      onPopFocus,
      onUndoPinned,
      onShowResolved,
    });

    expect(screen.getByText(/Completed — pinned/i)).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: /Back to Shower Enclosure/i }));
    expect(onPopFocus).toHaveBeenCalledTimes(1);

    fireEvent.click(screen.getByRole("button", { name: /^Undo$/i }));
    expect(onUndoPinned).toHaveBeenCalledTimes(1);

    fireEvent.click(screen.getByRole("button", { name: /Show resolved/i }));
    expect(onShowResolved).toHaveBeenCalledTimes(1);
  });
});

describe("LineageView — Band 3 Unlocks Downstream (AC-8)", () => {
  it("groups downstream items By Room by default and toggles to By Distance with Direct vs Further Downstream", () => {
    const graph = buildRichScenarioGraph();
    const onPushFocus = vi.fn();

    renderLineage(graph, { focusId: "task_quotes", onPushFocus });

    const band3 = screen.getByRole("region", { name: /downstream/i });
    expect(within(band3).getByText(/Unlocks \d+ directly · \d+ total/i)).toBeInTheDocument();

    expect(within(band3).getByRole("button", { name: /By Room/i })).toHaveAttribute(
      "aria-pressed",
      "true",
    );
    expect(within(band3).getByRole("heading", { name: "Primary Bathroom" })).toBeInTheDocument();
    expect(within(band3).getByRole("heading", { name: "Kitchen" })).toBeInTheDocument();
    expect(within(band3).getByRole("heading", { name: "Any room" })).toBeInTheDocument();
    expect(within(band3).getAllByText("Unblocks right away").length).toBeGreaterThan(0);
    expect(within(band3).getAllByText("Still needs other blockers").length).toBeGreaterThan(0);

    fireEvent.click(within(band3).getByRole("button", { name: /By Distance/i }));
    expect(within(band3).getByRole("button", { name: /By Distance/i })).toHaveAttribute(
      "aria-pressed",
      "true",
    );
    expect(within(band3).getByText(/^Direct$/i)).toBeInTheDocument();
    expect(within(band3).getByText(/^Further Downstream$/i)).toBeInTheDocument();

    fireEvent.click(within(band3).getByRole("button", { name: /^Shower Enclosure/i }));
    expect(onPushFocus).toHaveBeenCalledWith("deliv_shower");
  });

  it("shows 'Helps move T downstream' header for ADVANCES / partial-only tasks", () => {
    const graph = buildRichScenarioGraph();
    renderLineage(graph, { focusId: "task_push_inspector" });

    const band3 = screen.getByRole("region", { name: /downstream/i });
    expect(within(band3).getByText(/Helps move 2 downstream/i)).toBeInTheDocument();
  });

  it("shows 'Downstream items (T)' and live semantic status pills when focused node is resolved/pinned", () => {
    const graph = buildRichScenarioGraph();
    renderLineage(graph, {
      focusId: "task_done",
      pinnedCompletedId: "task_done",
    });

    const band3 = screen.getByRole("region", { name: /downstream/i });
    expect(within(band3).getByText(/Downstream items \(\d+\)/i)).toBeInTheDocument();
    expect(within(band3).queryByText("Still needs other blockers")).not.toBeInTheDocument();
    expect(within(band3).getByText("Request Glazing Quotes")).toBeInTheDocument();
    expect(within(band3).getByText("Actionable now")).toBeInTheDocument();
  });

  it("shows empty downstream message when nothing depends on focused node", () => {
    const graph = buildRichScenarioGraph();
    renderLineage(graph, { focusId: "task_final_clean" });

    expect(screen.getByText(/Nothing depends on this item yet/i)).toBeInTheDocument();
  });
});

describe("LineageView — Focus… Bottom Sheet (AC-6 & AC-8)", () => {
  it("supports tabs, All | Needs my action bottleneck toggle, combined Space + Bundle filter, search, and hidden hint", () => {
    const graph = buildRichScenarioGraph();
    const onSelectFocus = vi.fn();

    renderLineage(graph, {
      focusId: "deliv_shower",
      onSelectFocus,
    });

    fireEvent.click(screen.getByRole("button", { name: /focus/i }));
    const dialog = screen.getByRole("dialog", { name: /focus/i });

    for (const tabName of ["Top", "Spaces", "Bundles", "Contacts", "Gates"]) {
      expect(
        within(dialog).getByRole("tab", { name: new RegExp(`^${tabName}$`, "i") }),
      ).toBeInTheDocument();
    }

    expect(within(dialog).getByText(/Paused\/resolved hidden — toggle in ⋯/i)).toBeInTheDocument();

    expect(within(dialog).getByText("Inspector Site Signoff")).toBeInTheDocument();
    fireEvent.click(within(dialog).getByRole("button", { name: /Needs my action/i }));
    expect(within(dialog).queryByText("Inspector Site Signoff")).not.toBeInTheDocument();
    expect(within(dialog).getByText("Request Glazing Quotes")).toBeInTheDocument();

    fireEvent.click(within(dialog).getByRole("button", { name: /^All$/i }));
    const spaceSelect = within(dialog).getByLabelText(/Filter by space/i);
    const bundleSelect = within(dialog).getByLabelText(/Filter by bundle/i);
    fireEvent.change(spaceSelect, { target: { value: "space_bath" } });
    fireEvent.change(bundleSelect, { target: { value: "bundle_glazing" } });

    expect(within(dialog).getByText("Shower Enclosure")).toBeInTheDocument();
    expect(within(dialog).queryByText("Final Deep Clean")).not.toBeInTheDocument();

    fireEvent.change(spaceSelect, { target: { value: "" } });
    fireEvent.change(bundleSelect, { target: { value: "" } });
    const searchInput = within(dialog).getByRole("searchbox", { name: /search/i });
    fireEvent.change(searchInput, { target: { value: "HOA Quiet" } });
    expect(within(dialog).getByText("HOA Quiet Window")).toBeInTheDocument();
    fireEvent.change(searchInput, { target: { value: "" } });

    fireEvent.click(within(dialog).getByRole("tab", { name: /^Spaces$/i }));
    expect(within(dialog).getByRole("button", { name: "Primary Bathroom" })).toBeInTheDocument();

    fireEvent.click(within(dialog).getByRole("tab", { name: /^Bundles$/i }));
    expect(within(dialog).getByRole("button", { name: "Glazing Package" })).toBeInTheDocument();

    fireEvent.click(within(dialog).getByRole("tab", { name: /^Contacts$/i }));
    expect(within(dialog).getByText("Alex Rivera")).toBeInTheDocument();

    fireEvent.click(within(dialog).getByRole("tab", { name: /^Gates$/i }));
    expect(within(dialog).getByText("HOA Quiet Window")).toBeInTheDocument();
    expect(within(dialog).queryByText("Framing Inspection")).not.toBeInTheDocument();

    fireEvent.click(within(dialog).getByRole("button", { name: /HOA Quiet Window/i }));
    expect(onSelectFocus).toHaveBeenCalledWith("gate_date_only");
    expect(screen.queryByRole("dialog", { name: /focus/i })).not.toBeInTheDocument();
  });

  it("dismisses Focus… sheet on Escape and backdrop click, and shows resolved gates when Show resolved is ON", () => {
    const graph = buildRichScenarioGraph();
    renderLineage(graph, {
      focusId: "deliv_shower",
      filters: createDefaultFilters({ showResolved: true, showDeferred: true }),
    });

    fireEvent.click(screen.getByRole("button", { name: /focus/i }));
    const dialog = screen.getByRole("dialog", { name: /focus/i });
    expect(within(dialog).queryByText(/toggle in ⋯/i)).not.toBeInTheDocument();

    fireEvent.click(within(dialog).getByRole("tab", { name: /^Gates$/i }));
    expect(within(dialog).getByText("Framing Inspection")).toBeInTheDocument();

    fireEvent.keyDown(document, { key: "Escape" });
    expect(screen.queryByRole("dialog", { name: /focus/i })).not.toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: /focus/i }));
    const backdrop = screen.getByTestId("lineage-sheet-backdrop");
    fireEvent.click(backdrop);
    expect(screen.queryByRole("dialog", { name: /focus/i })).not.toBeInTheDocument();
  });
});

describe("LineageView — Group Chain Summary (AC-8)", () => {
  it("renders 3-section Group Chain Summary for Space with external blockers, members, downstream, Details & Links, and Open Map", () => {
    const graph = buildRichScenarioGraph();
    const onPushFocus = vi.fn();
    const onInspectEntity = vi.fn();
    const onSwitchToMap = vi.fn();

    renderLineage(graph, {
      focusId: "space_bath",
      graphFocusStack: ["space_bath"],
      onPushFocus,
      onInspectEntity,
      onSwitchToMap,
    });

    expect(screen.getByRole("heading", { name: "Primary Bathroom" })).toBeInTheDocument();

    const blockersSection = screen.getByRole("region", {
      name: /External Blockers Holding This Group Back/i,
    });
    expect(within(blockersSection).getByText("Request Glazing Quotes")).toBeInTheDocument();
    expect(within(blockersSection).getByText("Actionable now")).toBeInTheDocument();
    expect(within(blockersSection).getByText("Order Brass Hardware")).toBeInTheDocument();

    const membersSection = screen.getByRole("region", {
      name: /Items in Primary Bathroom/i,
    });
    expect(within(membersSection).getByText("Shower Enclosure")).toBeInTheDocument();
    expect(within(membersSection).getByText("Mount Vanity Fixtures")).toBeInTheDocument();

    const downstreamSection = screen.getByRole("region", {
      name: /Downstream Impact Outside This Group/i,
    });
    expect(within(downstreamSection).getByText("Final Deep Clean")).toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: /Details & Links/i }));
    expect(onInspectEntity).toHaveBeenCalledWith("space_bath");

    fireEvent.click(screen.getByRole("button", { name: /Open Map/i }));
    expect(onSwitchToMap).toHaveBeenCalledTimes(1);

    fireEvent.click(
      within(blockersSection).getByRole("button", { name: /Request Glazing Quotes/i }),
    );
    expect(onPushFocus).toHaveBeenCalledWith("task_quotes");
  });

  it("renders Group Chain Summary for Bundle and Contact", () => {
    const graph = buildRichScenarioGraph();
    renderLineage(graph, { focusId: "bundle_glazing" });

    expect(screen.getByRole("heading", { name: "Glazing Package" })).toBeInTheDocument();
    expect(screen.getByText(/Items in Glazing Package/i)).toBeInTheDocument();

    cleanup();
    renderLineage(graph, { focusId: "contact_inspector" });
    expect(screen.getByRole("heading", { name: "Jordan Lee" })).toBeInTheDocument();
    expect(screen.getByText(/Items in Jordan Lee/i)).toBeInTheDocument();
    expect(screen.getByText("Inspector Site Signoff")).toBeInTheDocument();
  });
  it("renders calm empty notices when a group has no members, blockers, or downstream items", () => {
    const base = createEmptyGraph();
    const graph: CasaOpsGraph = {
      ...base,
      spaces: {
        space_empty: makeSpace("space_empty", "Guest Room"),
      },
    };
    renderLineage(graph, { focusId: "space_empty" });

    expect(screen.getByText(/No external blockers holding this group back/i)).toBeInTheDocument();
    expect(screen.getByText(/No visible items in this group/i)).toBeInTheDocument();
    expect(screen.getByText(/No downstream items outside this group/i)).toBeInTheDocument();
  });
});

describe("LineageView — Edge Cases & Interactions", () => {
  it("dismisses Display sheet on backdrop click and Done button, and shows partial hidden hints in Focus… sheet", () => {
    const graph = buildRichScenarioGraph();

    renderLineage(graph, {
      focusId: "deliv_shower",
      filters: createDefaultFilters({ showResolved: true, showDeferred: false }),
    });

    fireEvent.click(screen.getByRole("button", { name: /display options/i }));
    fireEvent.click(screen.getByTestId("lineage-display-backdrop"));
    expect(screen.queryByRole("dialog", { name: /display options/i })).not.toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: /focus/i }));
    expect(screen.getByText(/Paused hidden — toggle in ⋯/i)).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: /^Close$/i }));
    expect(screen.queryByRole("dialog", { name: /focus/i })).not.toBeInTheDocument();

    cleanup();
    renderLineage(graph, {
      focusId: "deliv_shower",
      filters: createDefaultFilters({ showResolved: false, showDeferred: true }),
    });
    fireEvent.click(screen.getByRole("button", { name: /focus/i }));
    expect(screen.getByText(/Resolved hidden — toggle in ⋯/i)).toBeInTheDocument();
  });

  it("navigates to Space/Bundle via Band 2 chips, handles all-resolved connected landing, and smoothly scrolls on focus change", () => {
    const graph = buildRichScenarioGraph();
    const onPushFocus = vi.fn();
    const scrollSpy = vi.fn();
    Element.prototype.scrollIntoView = scrollSpy;
    const derived = mustDerive(graph, TODAY);

    const { rerender } = render(
      <LineageView
        graph={graph}
        derived={derived}
        today={TODAY}
        focusId="deliv_shower"
        graphFocusStack={["deliv_shower"]}
        filters={createDefaultFilters()}
        bottlenecksAll={[]}
        bottlenecksMine={[]}
        pinnedCompletedId={null}
        onPushFocus={onPushFocus}
        onPopFocus={vi.fn()}
        onSelectFocus={vi.fn()}
        onUpdateFilters={vi.fn()}
        onInspectEntity={vi.fn()}
        onSwitchToMap={vi.fn()}
        onUndoPinned={vi.fn()}
        onShowResolved={vi.fn()}
        onOpenCapture={vi.fn()}
        onBackToFocus={vi.fn()}
      />,
    );

    const center = screen.getByRole("region", { name: /focused item/i });
    fireEvent.click(within(center).getByRole("button", { name: "Primary Bathroom" }));
    expect(onPushFocus).toHaveBeenCalledWith("space_bath");

    fireEvent.click(within(center).getByRole("button", { name: "Glazing Package" }));
    expect(onPushFocus).toHaveBeenCalledWith("bundle_glazing");

    // Re-centering on a different node triggers smooth scrollIntoView
    rerender(
      <LineageView
        graph={graph}
        derived={derived}
        today={TODAY}
        focusId="task_quotes"
        graphFocusStack={["deliv_shower", "task_quotes"]}
        filters={createDefaultFilters()}
        bottlenecksAll={[]}
        bottlenecksMine={[]}
        pinnedCompletedId={null}
        onPushFocus={onPushFocus}
        onPopFocus={vi.fn()}
        onSelectFocus={vi.fn()}
        onUpdateFilters={vi.fn()}
        onInspectEntity={vi.fn()}
        onSwitchToMap={vi.fn()}
        onUndoPinned={vi.fn()}
        onShowResolved={vi.fn()}
        onOpenCapture={vi.fn()}
        onBackToFocus={vi.fn()}
      />,
    );
    expect(scrollSpy).toHaveBeenCalled();

    // All connected nodes resolved -> no active chains visible card
    cleanup();
    const emptyBase = createEmptyGraph();
    const allResolvedGraph: CasaOpsGraph = {
      ...emptyBase,
      tasks: {
        t_a: makeTask("t_a", "Done Step A", { status: "done" }),
        t_b: makeTask("t_b", "Done Step B", { status: "done" }),
      },
      edges: {
        ...emptyBase.edges,
        depends_on: [{ from_id: "t_b", to_id: "t_a" }],
      },
    };
    renderLineage(allResolvedGraph, { focusId: null, bottlenecksAll: [], bottlenecksMine: [] });
    expect(screen.getByText(/No active chains visible/i)).toBeInTheDocument();
  });

  it("matches multi-hop Gate->Gate chains under Space and Bundle filters, shows overdue bottleneck pill, inherited cause status pill, and honors prefers-reduced-motion", () => {
    const base = createEmptyGraph();
    const graph: CasaOpsGraph = {
      ...base,
      spaces: {
        space_bath: makeSpace("space_bath", "Primary Bathroom"),
      },
      bundles: {
        bundle_glazing: makeBundle("bundle_glazing", "Glazing Package"),
      },
      contacts: {
        contact_inspector: makeContact("contact_inspector", "Jordan Lee", "Inspector"),
      },
      gates: {
        gate_upstream: makeGate("gate_upstream", "Utility Permit Clearance", {
          ball_in_court: "external",
          follow_up_date: "2026-10-01", // overdue relative to TODAY (2026-10-03)
        }),
        gate_downstream: makeGate("gate_downstream", "Building Inspection Approval"),
      },
      deliverables: {
        deliv_shower: makeDeliverable("deliv_shower", "Shower Enclosure"),
      },
      tasks: {
        task_install: makeTask("task_install", "Install Shower Glass"),
      },
      edges: {
        ...base.edges,
        depends_on: [
          { from_id: "gate_downstream", to_id: "gate_upstream" },
          { from_id: "deliv_shower", to_id: "gate_downstream" },
        ],
        fulfills: [{ task_id: "task_install", deliverable_id: "deliv_shower" }],
        in_space: [{ entity_id: "deliv_shower", space_id: "space_bath" }],
        in_bundle: [{ entity_id: "deliv_shower", bundle_id: "bundle_glazing" }],
        has_contact: [
          { entity_id: "gate_upstream", contact_id: "contact_inspector", role: "selected" },
        ],
      },
    };

    const originalMatchMedia = window.matchMedia;
    const scrollSpy = vi.fn();
    Element.prototype.scrollIntoView = scrollSpy;
    Object.defineProperty(window, "matchMedia", {
      writable: true,
      configurable: true,
      value: vi.fn().mockImplementation((query: string) => ({
        matches: query === "(prefers-reduced-motion: reduce)",
        media: query,
        onchange: null,
        addListener: vi.fn(),
        removeListener: vi.fn(),
        addEventListener: vi.fn(),
        removeEventListener: vi.fn(),
        dispatchEvent: vi.fn(),
      })),
    });

    try {
      const derived = mustDerive(graph, TODAY);
      const bottlenecksAll = getTopBottlenecks(graph, derived, TODAY, {
        limit: 5,
        needsMyActionOnly: false,
      });

      const { rerender } = render(
        <LineageView
          graph={graph}
          derived={derived}
          today={TODAY}
          focusId="task_install"
          graphFocusStack={["task_install"]}
          filters={createDefaultFilters()}
          bottlenecksAll={bottlenecksAll}
          bottlenecksMine={bottlenecksAll}
          pinnedCompletedId={null}
          onPushFocus={vi.fn()}
          onPopFocus={vi.fn()}
          onSelectFocus={vi.fn()}
          onUpdateFilters={vi.fn()}
          onInspectEntity={vi.fn()}
          onSwitchToMap={vi.fn()}
          onUndoPinned={vi.fn()}
          onShowResolved={vi.fn()}
          onOpenCapture={vi.fn()}
          onBackToFocus={vi.fn()}
        />,
      );

      // 1. Inherited cause row renders parent Deliverable's semantic status pill ("Blocked")
      const band1 = screen.getByRole("region", { name: /blocked by/i });
      fireEvent.click(within(band1).getByRole("button", { name: /Blocked by 1/i }));
      const inheritedBtn = within(band1).getByRole("button", {
        name: /Blocked via Deliverable: Shower Enclosure/i,
      });
      expect(within(inheritedBtn).getByText("Blocked")).toBeInTheDocument();

      // 2. Focus… sheet multi-hop Gate->Gate matches combined Space + Bundle filter AND applies overdue class
      fireEvent.click(screen.getByRole("button", { name: /focus/i }));
      const dialog = screen.getByRole("dialog", { name: /focus/i });
      fireEvent.change(within(dialog).getByLabelText(/Filter by Space/i), {
        target: { value: "space_bath" },
      });
      fireEvent.change(within(dialog).getByLabelText(/Filter by Bundle/i), {
        target: { value: "bundle_glazing" },
      });

      const overdueBtn = within(dialog).getByRole("button", {
        name: /Utility Permit Clearance.*Overdue 2d/i,
      });
      const overduePill = within(overdueBtn).getByText("Overdue 2d");
      expect(overduePill.className).toMatch(/state_waiting_overdue/);

      fireEvent.click(within(dialog).getByRole("tab", { name: /^Gates$/i }));
      expect(within(dialog).getByText("Utility Permit Clearance")).toBeInTheDocument();
      expect(within(dialog).getByText("Building Inspection Approval")).toBeInTheDocument();

      // 3. Re-centering respects prefers-reduced-motion: reduce (behavior: "auto")
      rerender(
        <LineageView
          graph={graph}
          derived={derived}
          today={TODAY}
          focusId="gate_upstream"
          graphFocusStack={["task_install", "gate_upstream"]}
          filters={createDefaultFilters()}
          bottlenecksAll={bottlenecksAll}
          bottlenecksMine={bottlenecksAll}
          pinnedCompletedId={null}
          onPushFocus={vi.fn()}
          onPopFocus={vi.fn()}
          onSelectFocus={vi.fn()}
          onUpdateFilters={vi.fn()}
          onInspectEntity={vi.fn()}
          onSwitchToMap={vi.fn()}
          onUndoPinned={vi.fn()}
          onShowResolved={vi.fn()}
          onOpenCapture={vi.fn()}
          onBackToFocus={vi.fn()}
        />,
      );
      expect(scrollSpy).toHaveBeenCalledWith({ behavior: "auto", block: "nearest" });
    } finally {
      Object.defineProperty(window, "matchMedia", {
        writable: true,
        configurable: true,
        value: originalMatchMedia,
      });
    }
  });
});

describe("LineageView — Code-Split Purity & Canonical CSS Tokens", () => {
  it("keeps LineageView cleanly decoupled from React Flow and Dagre modules", () => {
    expect(lineageViewSource).not.toMatch(/@xyflow\/react/);
    expect(lineageViewSource).not.toMatch(/@dagrejs\/dagre/);
    expect(lineageViewSource).not.toMatch(/from\s+["']\.\/layout["']/);
  });

  it("uses only canonical CSS custom properties defined in tokens.css with no hardcoded white text", () => {
    const definedTokens = new Set(
      Array.from(tokensCss.matchAll(/(--[a-z0-9-]+)\s*:/gi), (match) => match[1]),
    );
    const usedTokens = Array.from(
      lineageViewCss.matchAll(/var\(\s*(--[a-z0-9-]+)/gi),
      (match) => match[1],
    );
    const undefinedTokens = usedTokens.filter((token) => !definedTokens.has(token));

    expect(undefinedTokens).toEqual([]);
    expect(lineageViewCss).not.toMatch(/#fff(?:fff)?\b/i);
  });
});

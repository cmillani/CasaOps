import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { ReactFlowProvider } from "@xyflow/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type {
  BlockableEntityType,
  CasaOpsGraph,
  DerivedGraphState,
  EntityId,
  IsoDate,
  Priority,
} from "../../domain";
import { deriveGraphState } from "../../domain";
import { installReactFlowTestStubs } from "../../test/reactFlowStub";
import { GraphCanvas, type GraphCanvasProps } from "./GraphCanvas";
import { GraphLegend } from "./GraphLegend";
import { GraphNodeCard, type GraphNodeCardData } from "./GraphNodeCard";
import { GraphToolbar, type GraphToolbarProps } from "./GraphToolbar";
import * as graphLayout from "./layout";
import type {
  BottleneckItem,
  FocusHighlight,
  FocusNodeRole,
  GraphEdgeViewModel,
  GraphFilterState,
  GraphNodeViewModel,
  GraphNodeVisualState,
  GraphProjectionResult,
} from "./types";

const TODAY: IsoDate = "2026-06-15";

function createBaseGraph(): CasaOpsGraph {
  return {
    cancellation_reviews: [],
    timeline: [],
    reference_specs: [],
    fixtures: {},
    floor_plans: [],
    regions: [],
    spaces: {
      "space-home": {
        id: "space-home",
        title: "Main House",
        description: "",
        parent_id: null,
        created_at: "2026-01-01T00:00:00Z",
        updated_at: "2026-01-01T00:00:00Z",
      },
      "space-bath": {
        id: "space-bath",
        title: "Primary Bath",
        description: "",
        parent_id: "space-home",
        created_at: "2026-01-01T00:00:00Z",
        updated_at: "2026-01-01T00:00:00Z",
      },
      "space-kitchen": {
        id: "space-kitchen",
        title: "Kitchen",
        description: "",
        parent_id: "space-home",
        created_at: "2026-01-01T00:00:00Z",
        updated_at: "2026-01-01T00:00:00Z",
      },
    },
    bundles: {
      "bundle-glazing": {
        id: "bundle-glazing",
        title: "Glazing Package",
        description: "",
        kind: "work_window",
        notes: "",
        created_at: "2026-01-01T00:00:00Z",
        updated_at: "2026-01-01T00:00:00Z",
      },
    },
    contacts: {
      "contact-glass": {
        id: "contact-glass",
        name: "Apex Glazing",
        role_or_trade: "Glazier",
        phone: "",
        email: "",
        notes: "",
        created_at: "2026-01-01T00:00:00Z",
        updated_at: "2026-01-01T00:00:00Z",
      },
    },
    gates: {
      "gate-permit": {
        id: "gate-permit",
        title: "City Permit Approved",
        description: "",
        status: "locked",
        priority: "P0",
        ball_in_court: "external",
        parent_id: null,
        unlock_date: null,
        follow_up_date: "2026-06-10",
        created_at: "2026-01-01T00:00:00Z",
        updated_at: "2026-01-01T00:00:00Z",
      },
    },
    deliverables: {
      "deliv-shower": {
        id: "deliv-shower",
        title: "Shower Enclosure",
        description: "",
        status: "in_progress",
        priority: "P1",
        created_at: "2026-01-01T00:00:00Z",
        updated_at: "2026-01-01T00:00:00Z",
      },
    },
    tasks: {
      "task-quote": {
        id: "task-quote",
        title: "Request Glazing Quotes",
        description: "",
        status: "todo",
        priority: "P1",
        execution_type: "outreach",
        ball_in_court: "me",
        parent_id: null,
        follow_up_date: null,
        scheduled_date: null,
        recurrence: null,
        created_at: "2026-01-01T00:00:00Z",
        updated_at: "2026-01-01T00:00:00Z",
      },
      "task-install": {
        id: "task-install",
        title: "Install Shower Enclosure",
        description: "",
        status: "todo",
        priority: "P2",
        execution_type: "vendor",
        ball_in_court: "me",
        parent_id: null,
        follow_up_date: null,
        scheduled_date: null,
        recurrence: null,
        created_at: "2026-01-01T00:00:00Z",
        updated_at: "2026-01-01T00:00:00Z",
      },
      "task-standalone": {
        id: "task-standalone",
        title: "Order Cabinet Pulls",
        description: "",
        status: "todo",
        priority: "P3",
        execution_type: "purchase",
        ball_in_court: "me",
        parent_id: null,
        follow_up_date: null,
        scheduled_date: null,
        recurrence: null,
        created_at: "2026-01-01T00:00:00Z",
        updated_at: "2026-01-01T00:00:00Z",
      },
    },
    edges: {
      depends_on: [
        { from_id: "deliv-shower", to_id: "task-quote" },
        { from_id: "task-quote", to_id: "gate-permit" },
      ],
      fulfills: [{ task_id: "task-install", deliverable_id: "deliv-shower" }],
      advances: [],
      in_space: [
        { entity_id: "deliv-shower", space_id: "space-bath" },
        { entity_id: "task-quote", space_id: "space-bath" },
        { entity_id: "task-install", space_id: "space-bath" },
        { entity_id: "task-standalone", space_id: "space-kitchen" },
      ],
      in_bundle: [{ entity_id: "deliv-shower", bundle_id: "bundle-glazing" }],
      has_contact: [{ entity_id: "gate-permit", contact_id: "contact-glass", role: null }],
      targets: [],
    },
  };
}

function makeNodeViewModel(
  id: EntityId,
  overrides: Partial<GraphNodeViewModel> = {},
): GraphNodeViewModel {
  const entityType: BlockableEntityType = overrides.entityType ?? "task";
  const priority: Priority = overrides.priority ?? "P2";
  return {
    id,
    entityType,
    title: overrides.title ?? `Item ${id}`,
    visualState: overrides.visualState ?? "actionable",
    statusLabel: overrides.statusLabel ?? "Actionable now",
    statusDetail: overrides.statusDetail ?? null,
    isPinnedCompleted: overrides.isPinnedCompleted ?? false,
    priority,
    effectivePriority: overrides.effectivePriority ?? priority,
    isPriorityInherited: overrides.isPriorityInherited ?? false,
    prioritySourceTitle: overrides.prioritySourceTitle ?? null,
    executionType: overrides.executionType ?? "diy",
    executionLabel: overrides.executionLabel ?? "DIY",
    isOverdue: overrides.isOverdue ?? false,
    overdueDays: overrides.overdueDays ?? null,
    waitDateLabel: overrides.waitDateLabel ?? null,
    inheritedBlockSource: overrides.inheritedBlockSource ?? null,
    spaceIds: overrides.spaceIds ?? ["space-bath"],
    primarySpaceLabel: overrides.primarySpaceLabel ?? "Primary Bath",
    bundleIds: overrides.bundleIds ?? [],
    blastRadius: overrides.blastRadius ?? {
      immediately_unblocks_ids: [],
      partially_unblocks_ids: [],
      downstream_ids: [],
      total: 0,
    },
    visibleDownstreamCount: overrides.visibleDownstreamCount ?? 0,
    hiddenDownstreamCount: overrides.hiddenDownstreamCount ?? 0,
    impactBadgeKind: overrides.impactBadgeKind ?? "none",
    impactBadgeCount: overrides.impactBadgeCount ?? 0,
    scopeRole: overrides.scopeRole ?? "in_scope",
    hiddenUpstreamOutsideFilterCount: overrides.hiddenUpstreamOutsideFilterCount ?? 0,
    isStandalone: overrides.isStandalone ?? false,
    isResolved: overrides.isResolved ?? false,
    isEffectivelyDeferred: overrides.isEffectivelyDeferred ?? false,
    deferredConflictCount: overrides.deferredConflictCount ?? 0,
  };
}

function makeProjection(
  nodes: readonly GraphNodeViewModel[],
  edges: readonly GraphEdgeViewModel[],
  overrides: Partial<GraphProjectionResult> = {},
): GraphProjectionResult {
  const nodesById = new Map<EntityId, GraphNodeViewModel>();
  const connectedNodeIds: EntityId[] = [];
  const standaloneNodeIds: EntityId[] = [];

  for (const node of nodes) {
    nodesById.set(node.id, node);
    if (node.isStandalone) {
      standaloneNodeIds.push(node.id);
    } else {
      connectedNodeIds.push(node.id);
    }
  }

  return {
    nodes,
    edges,
    nodesById,
    counts: overrides.counts ?? {
      visibleCount: nodes.length,
      totalBlockableCount: nodes.length + 2,
      hiddenResolvedCount: 1,
      hiddenDeferredCount: 1,
      hiddenStandaloneCount: 0,
      hiddenOutOfScopeCount: 0,
      activeScopeFilterCount: 0,
    },
    connectedNodeIds: overrides.connectedNodeIds ?? connectedNodeIds,
    standaloneNodeIds: overrides.standaloneNodeIds ?? standaloneNodeIds,
    totalVisibleEdgeCount: overrides.totalVisibleEdgeCount ?? edges.length,
    scopeFilterWidenedForGroup: overrides.scopeFilterWidenedForGroup ?? null,
    autoHiddenStandaloneCount: overrides.autoHiddenStandaloneCount ?? 0,
  };
}

function makeDefaultFilters(overrides: Partial<GraphFilterState> = {}): GraphFilterState {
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

function makeSampleProjection(): {
  readonly graph: CasaOpsGraph;
  readonly derived: DerivedGraphState;
  readonly projection: GraphProjectionResult;
  readonly bottlenecksAll: readonly BottleneckItem[];
  readonly bottlenecksMine: readonly BottleneckItem[];
} {
  const graph = createBaseGraph();
  const derivedResult = deriveGraphState(graph, TODAY);
  if (!derivedResult.ok) {
    throw new Error(`Unexpected domain error: ${derivedResult.error.message}`);
  }
  const derived = derivedResult.value;

  const gateNode = makeNodeViewModel("gate-permit", {
    entityType: "gate",
    title: "City Permit Approved",
    visualState: "waiting_external",
    statusLabel: "Waiting on Apex Glazing",
    priority: "P0",
    effectivePriority: "P0",
    executionType: null,
    executionLabel: "Gate",
    isOverdue: true,
    overdueDays: 5,
    blastRadius: {
      immediately_unblocks_ids: ["task-quote"],
      partially_unblocks_ids: ["deliv-shower", "task-install"],
      downstream_ids: ["task-quote", "deliv-shower", "task-install"],
      total: 3,
    },
    visibleDownstreamCount: 3,
    impactBadgeKind: "unlocks",
    impactBadgeCount: 3,
  });

  const quoteNode = makeNodeViewModel("task-quote", {
    entityType: "task",
    title: "Request Glazing Quotes",
    visualState: "blocked",
    statusLabel: "Blocked",
    priority: "P1",
    effectivePriority: "P1",
    executionType: "outreach",
    executionLabel: "Outreach",
    blastRadius: {
      immediately_unblocks_ids: ["deliv-shower"],
      partially_unblocks_ids: ["task-install"],
      downstream_ids: ["deliv-shower", "task-install"],
      total: 2,
    },
    visibleDownstreamCount: 2,
    impactBadgeKind: "unlocks",
    impactBadgeCount: 2,
  });

  const showerNode = makeNodeViewModel("deliv-shower", {
    entityType: "deliverable",
    title: "Shower Enclosure",
    visualState: "blocked",
    statusLabel: "Blocked",
    priority: "P1",
    effectivePriority: "P1",
    executionType: null,
    executionLabel: "Deliverable",
    bundleIds: ["bundle-glazing"],
  });

  const installNode = makeNodeViewModel("task-install", {
    entityType: "task",
    title: "Install Shower Enclosure",
    visualState: "blocked",
    statusLabel: "Blocked",
    priority: "P2",
    effectivePriority: "P1",
    isPriorityInherited: true,
    prioritySourceTitle: "Shower Enclosure",
    executionType: "vendor",
    executionLabel: "Vendor",
    inheritedBlockSource: {
      id: "deliv-shower",
      title: "Shower Enclosure",
      kind: "deliverable",
    },
  });

  const edges: GraphEdgeViewModel[] = [
    {
      id: "depends_on:gate-permit->task-quote",
      source: "gate-permit",
      target: "task-quote",
      kind: "depends_on",
      legendLabel: "Blocks",
      tooltipText: "“City Permit Approved” blocks “Request Glazing Quotes”",
      isSourceResolved: false,
      carriesInheritedBlock: false,
    },
    {
      id: "depends_on:task-quote->deliv-shower",
      source: "task-quote",
      target: "deliv-shower",
      kind: "depends_on",
      legendLabel: "Blocks",
      tooltipText: "“Request Glazing Quotes” blocks “Shower Enclosure”",
      isSourceResolved: false,
      carriesInheritedBlock: false,
    },
    {
      id: "fulfills:task-install->deliv-shower",
      source: "task-install",
      target: "deliv-shower",
      kind: "fulfills",
      legendLabel: "Delivers",
      tooltipText:
        "“Install Shower Enclosure” delivers “Shower Enclosure” · Inherits block from “Shower Enclosure”",
      isSourceResolved: false,
      carriesInheritedBlock: true,
    },
  ];

  const projection = makeProjection([gateNode, quoteNode, showerNode, installNode], edges, {
    counts: {
      visibleCount: 4,
      totalBlockableCount: 5,
      hiddenResolvedCount: 0,
      hiddenDeferredCount: 0,
      hiddenStandaloneCount: 1,
      hiddenOutOfScopeCount: 0,
      activeScopeFilterCount: 0,
    },
  });

  const bottlenecksAll: BottleneckItem[] = [
    {
      id: "gate-permit",
      entityType: "gate",
      title: "City Permit Approved",
      visualState: "waiting_external",
      statusLabel: "Overdue 5d",
      effectivePriority: "P0",
      isDeferredConflict: false,
      immediatelyUnblocksCount: 1,
      totalBlastRadius: 3,
      impactBadgeKind: "unlocks",
      needsMyAction: true,
    },
    {
      id: "task-quote",
      entityType: "task",
      title: "Request Glazing Quotes",
      visualState: "waiting_external",
      statusLabel: "Waiting on Apex Glazing",
      effectivePriority: "P1",
      isDeferredConflict: false,
      immediatelyUnblocksCount: 0,
      totalBlastRadius: 2,
      impactBadgeKind: "helps_move",
      needsMyAction: false,
    },
  ];

  const bottlenecksMine = bottlenecksAll.filter((item) => item.needsMyAction);

  return { graph, derived, projection, bottlenecksAll, bottlenecksMine };
}

function makeCanvasProps(overrides: Partial<GraphCanvasProps> = {}): GraphCanvasProps {
  const sample = makeSampleProjection();
  return {
    graph: sample.graph,
    derived: sample.derived,
    today: TODAY,
    projection: sample.projection,
    focusHighlight: null,
    bottleneckIds: new Set<EntityId>(["gate-permit"]),
    bottlenecksAll: sample.bottlenecksAll,
    bottlenecksMine: sample.bottlenecksMine,
    filters: makeDefaultFilters(),
    isDesktop: true,
    pinnedCompletedId: null,
    hasRefinementBar: false,
    isDrawerOpen: false,
    drawerStackLength: 0,
    isDrawerDirty: false,
    onUpdateFilters: vi.fn(),
    onClearScopeFilters: vi.fn(),
    onFilterToGroup: vi.fn(),
    onSelectFocus: vi.fn(),
    onClearFocus: vi.fn(),
    onInspectEntity: vi.fn(),
    onCloseInspect: vi.fn(),
    onSwitchToChain: vi.fn(),
    onUndoPinned: vi.fn(),
    onShowResolved: vi.fn(),
    ...overrides,
  };
}

let restoreStubs: (() => void) | null = null;

beforeEach(() => {
  restoreStubs = installReactFlowTestStubs();
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  restoreStubs?.();
  restoreStubs = null;
});

describe("GraphNodeCard (AC-2, AC-7)", () => {
  function renderCard(data: GraphNodeCardData) {
    return render(
      <ReactFlowProvider>
        <GraphNodeCard
          id={data.viewModel.id}
          data={data}
          type="graphNode"
          selected={data.isSelected}
          zIndex={1}
          isConnectable={false}
          positionAbsoluteX={0}
          positionAbsoluteY={0}
          dragging={false}
          draggable={false}
          selectable={true}
          deletable={false}
        />
      </ReactFlowProvider>,
    );
  }

  it("renders 3-row semantic card with inherited priority tooltip, Blocked via chip, boundary space & upstream cutoff pill", () => {
    const viewModel = makeNodeViewModel("task-install", {
      title: "Install Shower Enclosure",
      visualState: "blocked",
      statusLabel: "Blocked",
      priority: "P2",
      effectivePriority: "P1",
      isPriorityInherited: true,
      prioritySourceTitle: "Shower Enclosure",
      executionType: "vendor",
      executionLabel: "Vendor",
      inheritedBlockSource: {
        id: "deliv-shower",
        title: "Shower Enclosure",
        kind: "deliverable",
      },
      scopeRole: "boundary",
      primarySpaceLabel: "Kitchen",
      hiddenUpstreamOutsideFilterCount: 2,
      blastRadius: {
        immediately_unblocks_ids: ["task-a", "task-b"],
        partially_unblocks_ids: ["task-c"],
        downstream_ids: ["task-a", "task-b", "task-c"],
        total: 3,
      },
      impactBadgeKind: "unlocks",
      impactBadgeCount: 3,
      hiddenDownstreamCount: 1,
    });

    renderCard({
      viewModel,
      focusRole: null,
      isBottleneckHighlighted: false,
      isDimmed: false,
      isCompact: false,
      isZoomedOut: false,
      isSelected: false,
    });

    expect(screen.getByText("Vendor")).toBeInTheDocument();
    const priorityBadge = screen.getByText("P1 · raised");
    expect(priorityBadge).toHaveAttribute("title", "Raised because it blocks Shower Enclosure");
    expect(screen.getByText("Blocked")).toBeInTheDocument();
    expect(screen.getByText("Install Shower Enclosure")).toBeInTheDocument();
    expect(screen.getByText("Blocked via Shower Enclosure")).toBeInTheDocument();
    expect(screen.getByText("Kitchen")).toBeInTheDocument();
    expect(screen.getByText("+2 upstream outside filter")).toBeInTheDocument();

    const impactBadge = screen.getByText("Unlocks 3");
    expect(impactBadge.getAttribute("title")).toContain("Unblocks 2 right away");
    expect(impactBadge.getAttribute("title")).toContain("+1 outside filter");
  });

  it("renders muted Helps move N badge strictly when impactBadgeKind is helps_move and gates total=1 on bottleneck/focus", () => {
    const helpsMoveVm = makeNodeViewModel("task-push", {
      title: "Follow Up on Service Ticket",
      blastRadius: {
        immediately_unblocks_ids: [],
        partially_unblocks_ids: ["gate-permit"],
        downstream_ids: ["gate-permit"],
        total: 1,
      },
      impactBadgeKind: "helps_move",
      impactBadgeCount: 1,
    });

    // Not highlighted and total === 1 -> badge hidden
    const { rerender } = render(
      <ReactFlowProvider>
        <GraphNodeCard
          id={helpsMoveVm.id}
          data={{
            viewModel: helpsMoveVm,
            focusRole: null,
            isBottleneckHighlighted: false,
            isDimmed: false,
            isCompact: false,
            isZoomedOut: false,
            isSelected: false,
          }}
          type="graphNode"
          selected={false}
          zIndex={1}
          isConnectable={false}
          positionAbsoluteX={0}
          positionAbsoluteY={0}
          dragging={false}
          draggable={false}
          selectable={true}
          deletable={false}
        />
      </ReactFlowProvider>,
    );
    expect(screen.queryByText("Helps move 1")).not.toBeInTheDocument();

    // Bottleneck highlighted -> badge shown
    rerender(
      <ReactFlowProvider>
        <GraphNodeCard
          id={helpsMoveVm.id}
          data={{
            viewModel: helpsMoveVm,
            focusRole: null,
            isBottleneckHighlighted: true,
            isDimmed: false,
            isCompact: false,
            isZoomedOut: false,
            isSelected: false,
          }}
          type="graphNode"
          selected={false}
          zIndex={1}
          isConnectable={false}
          positionAbsoluteX={0}
          positionAbsoluteY={0}
          dragging={false}
          draggable={false}
          selectable={true}
          deletable={false}
        />
      </ReactFlowProvider>,
    );
    const badge = screen.getByText("Helps move 1");
    expect(badge).toBeInTheDocument();
    expect(badge.getAttribute("title")).toMatch(/doesn't auto-unlock|Helps move/i);
  });

  it("renders all 8 semantic visual states cleanly including Pinned resolved, dual-blocked Wait date, and Overdue chip", () => {
    const states: readonly {
      readonly state: GraphNodeVisualState;
      readonly statusLabel: string;
      readonly extra?: Partial<GraphNodeViewModel>;
      readonly expectedText: string;
    }[] = [
      {
        state: "resolved",
        statusLabel: "Done",
        extra: { isPinnedCompleted: true, isResolved: true },
        expectedText: "Pinned",
      },
      {
        state: "deferred_conflict",
        statusLabel: "Paused · Blocking 2",
        extra: { isEffectivelyDeferred: true, deferredConflictCount: 2 },
        expectedText: "Paused · Blocking 2",
      },
      {
        state: "deferred",
        statusLabel: "Paused",
        extra: { isEffectivelyDeferred: true },
        expectedText: "Paused",
      },
      { state: "ready", statusLabel: "Ready", expectedText: "Ready" },
      {
        state: "upcoming_date",
        statusLabel: "Wait date · Jul 10",
        extra: { entityType: "gate", waitDateLabel: "Jul 10" },
        expectedText: "Wait date · Jul 10",
      },
      {
        state: "blocked",
        statusLabel: "Blocked",
        extra: { entityType: "gate", waitDateLabel: "Jul 20" },
        expectedText: "Wait date · Jul 20",
      },
      {
        state: "waiting_external",
        statusLabel: "Waiting on Apex Glazing",
        extra: { isOverdue: true, overdueDays: 4 },
        expectedText: "Overdue 4d",
      },
      { state: "actionable", statusLabel: "Actionable now", expectedText: "Actionable now" },
    ];

    for (const entry of states) {
      cleanup();
      const vm = makeNodeViewModel(`node-${entry.state}`, {
        visualState: entry.state,
        statusLabel: entry.statusLabel,
        ...entry.extra,
      });
      renderCard({
        viewModel: vm,
        focusRole: null,
        isBottleneckHighlighted: false,
        isDimmed: false,
        isCompact: false,
        isZoomedOut: false,
        isSelected: false,
      });
      const card = screen.getByTestId(`graph-node-card-node-${entry.state}`);
      expect(card).toHaveAttribute("data-visual-state", entry.state);
      expect(screen.getByText(entry.expectedText)).toBeInTheDocument();
    }
  });

  it("applies semantic zoom (< 0.55): hides secondary room/inherited chips while retaining title, status icon, P0/P1, Unlocks N, and Paused · Blocking N", () => {
    const vm = makeNodeViewModel("node-conflict", {
      title: "Confirm Tile Delivery",
      visualState: "deferred_conflict",
      statusLabel: "Paused · Blocking 3",
      effectivePriority: "P0",
      primarySpaceLabel: "Primary Bath",
      inheritedBlockSource: { id: "deliv-1", title: "Tile Spec", kind: "deliverable" },
      blastRadius: {
        immediately_unblocks_ids: ["a", "b"],
        partially_unblocks_ids: [],
        downstream_ids: ["a", "b"],
        total: 2,
      },
      impactBadgeKind: "unlocks",
      impactBadgeCount: 2,
    });

    renderCard({
      viewModel: vm,
      focusRole: null,
      isBottleneckHighlighted: true,
      isDimmed: false,
      isCompact: false,
      isZoomedOut: true,
      isSelected: false,
    });

    expect(screen.getByText("Confirm Tile Delivery")).toBeInTheDocument();
    expect(screen.getByText("P0")).toBeInTheDocument();
    expect(screen.getByText("Paused · Blocking 3")).toBeInTheDocument();
    expect(screen.getByText("Unlocks 2")).toBeInTheDocument();
    // Secondary chips hidden at semantic zoom < 0.55
    expect(screen.queryByText("Blocked via Tile Spec")).not.toBeInTheDocument();
    expect(screen.queryByText("Primary Bath")).not.toBeInTheDocument();
  });
});

describe("GraphLegend (AC-2, AC-7)", () => {
  it("toggles open/closed and displays all 4 plain-English edge labels and semantic node cues", () => {
    const onToggle = vi.fn();
    const { rerender } = render(<GraphLegend isOpen={false} onToggle={onToggle} />);

    const trigger = screen.getByRole("button", { name: /legend/i });
    expect(trigger).toHaveAttribute("aria-expanded", "false");
    expect(screen.queryByRole("region", { name: /graph legend/i })).not.toBeInTheDocument();

    fireEvent.click(trigger);
    expect(onToggle).toHaveBeenCalledTimes(1);

    rerender(<GraphLegend isOpen={true} onToggle={onToggle} />);
    expect(trigger).toHaveAttribute("aria-expanded", "true");
    const panel = screen.getByRole("region", { name: /graph legend/i });
    expect(within(panel).getByText("Blocks")).toBeInTheDocument();
    expect(within(panel).getByText("Delivers")).toBeInTheDocument();
    expect(within(panel).getByText("Pushes Gate")).toBeInTheDocument();
    expect(within(panel).getByText("Part of")).toBeInTheDocument();
    expect(within(panel).getByText("Actionable now")).toBeInTheDocument();
    expect(within(panel).getByText("Ready")).toBeInTheDocument();
    expect(within(panel).getByText("Wait date")).toBeInTheDocument();
    expect(within(panel).getByText("Paused · Blocking work")).toBeInTheDocument();
    expect(within(panel).getByText("Cross-room boundary")).toBeInTheDocument();
  });
});

describe("GraphToolbar (AC-3, AC-5, AC-6)", () => {
  function makeToolbarProps(overrides: Partial<GraphToolbarProps> = {}): GraphToolbarProps {
    const sample = makeSampleProjection();
    return {
      graph: sample.graph,
      derived: sample.derived,
      projection: sample.projection,
      focusHighlight: null,
      filters: makeDefaultFilters(),
      bottlenecksAll: sample.bottlenecksAll,
      bottlenecksMine: sample.bottlenecksMine,
      pinnedCompletedId: null,
      onUpdateFilters: vi.fn(),
      onClearScopeFilters: vi.fn(),
      onFilterToGroup: vi.fn(),
      onSelectFocus: vi.fn(),
      onClearFocus: vi.fn(),
      onFitFocus: vi.fn(),
      onJumpToShelf: vi.fn(),
      onInspectEntity: vi.fn(),
      onSwitchToChain: vi.fn(),
      onUndoPinned: vi.fn(),
      onShowResolved: vi.fn(),
      ...overrides,
    };
  }

  it("supports Quick Focus Picker, Scope filter popovers with Space tree indentation, Display standalone toggle & Jump to shelf", () => {
    const onSelectFocus = vi.fn();
    const onUpdateFilters = vi.fn();
    const onJumpToShelf = vi.fn();
    const props = makeToolbarProps({ onSelectFocus, onUpdateFilters, onJumpToShelf });

    render(<GraphToolbar {...props} />);
    expect(screen.getByText("Showing 4 of 5")).toBeInTheDocument();

    // Quick Focus Picker search across entities and groups
    const searchInput = screen.getByRole("combobox", { name: /focus on/i });
    fireEvent.focus(searchInput);
    fireEvent.change(searchInput, { target: { value: "Glazing Package" } });
    fireEvent.click(screen.getByRole("option", { name: /glazing package/i }));
    expect(onSelectFocus).toHaveBeenCalledWith("bundle-glazing");

    // Space scope filter popover
    fireEvent.click(screen.getByRole("button", { name: /^Space/i }));
    const bathCheckbox = screen.getByLabelText("Primary Bath");
    fireEvent.click(bathCheckbox);
    expect(onUpdateFilters).toHaveBeenCalledTimes(1);
    const spaceUpdater = onUpdateFilters.mock.calls[0]?.[0] as (
      prev: GraphFilterState,
    ) => GraphFilterState;
    expect(spaceUpdater(makeDefaultFilters()).spaceIds).toEqual(["space-bath"]);

    // Inline standalone hidden chip
    fireEvent.click(screen.getByRole("button", { name: /1 standalone hidden/i }));
    const standaloneUpdater = onUpdateFilters.mock.calls[1]?.[0] as (
      prev: GraphFilterState,
    ) => GraphFilterState;
    expect(standaloneUpdater(makeDefaultFilters()).showStandalone).toBe(true);

    // Display popover checkboxes
    fireEvent.click(screen.getByRole("button", { name: /^Display/i }));
    fireEvent.click(screen.getByLabelText(/Show Paused/i));
    const pausedUpdater = onUpdateFilters.mock.calls[2]?.[0] as (
      prev: GraphFilterState,
    ) => GraphFilterState;
    expect(pausedUpdater(makeDefaultFilters()).showDeferred).toBe(true);
  });

  it("supports Bottlenecks toggle and Top Bottlenecks (K) popover with All | Needs my action filter", () => {
    const onSelectFocus = vi.fn();
    const onUpdateFilters = vi.fn();
    render(<GraphToolbar {...makeToolbarProps({ onSelectFocus, onUpdateFilters })} />);

    // Bottlenecks toggle button
    const toggleBtn = screen.getByRole("button", { name: /^Bottlenecks/i });
    fireEvent.click(toggleBtn);
    const updater = onUpdateFilters.mock.calls[0]?.[0] as (
      prev: GraphFilterState,
    ) => GraphFilterState;
    expect(updater(makeDefaultFilters()).highlightBottlenecks).toBe(true);

    // Top Bottlenecks (2) popover
    fireEvent.click(screen.getByRole("button", { name: /Top Bottlenecks \(2\)/i }));
    expect(screen.getByText("City Permit Approved")).toBeInTheDocument();
    expect(screen.getByText("Request Glazing Quotes")).toBeInTheDocument();
    expect(screen.getByText("Unlocks 3")).toBeInTheDocument();
    expect(screen.getByText("Helps move 2")).toBeInTheDocument();

    // Switch to Needs my action
    fireEvent.click(screen.getByRole("button", { name: /Needs my action/i }));
    expect(screen.getByText("City Permit Approved")).toBeInTheDocument();
    expect(screen.queryByText("Request Glazing Quotes")).not.toBeInTheDocument();

    // Jump & focus in 1 click
    fireEvent.click(screen.getByRole("button", { name: /City Permit Approved/i }));
    expect(onSelectFocus).toHaveBeenCalledWith("gate-permit");
  });

  it("renders Single-Node Focus Context Bar with pinned completion Undo/Show resolved and Group Focus Bar with widened notice", () => {
    const sample = makeSampleProjection();
    const onUndoPinned = vi.fn();
    const onShowResolved = vi.fn();
    const onFilterToGroup = vi.fn();
    const onClearScopeFilters = vi.fn();

    const singleFocus: FocusHighlight = {
      focusId: "gate-permit",
      focusKind: "single",
      focusEntityType: "gate",
      focusTitle: "City Permit Approved",
      nodeRoles: new Map<EntityId, FocusNodeRole>([["gate-permit", "focused"]]),
      highlightedEdgeIds: new Set(),
      memberIds: ["gate-permit"],
      upstreamRootIds: [],
      downstreamImmediateIds: ["task-quote"],
      downstreamPartialIds: ["deliv-shower", "task-install"],
      externalBlockerCount: 0,
      externalDownstreamCount: 3,
    };

    const { rerender } = render(
      <GraphToolbar
        {...makeToolbarProps({
          focusHighlight: singleFocus,
          pinnedCompletedId: "gate-permit",
          onUndoPinned,
          onShowResolved,
        })}
      />,
    );

    expect(screen.getByText(/Not blocked/i)).toBeInTheDocument();
    expect(screen.getByText(/Unblocks 1 right away/i)).toBeInTheDocument();
    expect(screen.getByText(/Completed — pinned/i)).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: /^Undo$/i }));
    expect(onUndoPinned).toHaveBeenCalledTimes(1);
    fireEvent.click(screen.getByRole("button", { name: /Show resolved/i }));
    expect(onShowResolved).toHaveBeenCalledTimes(1);

    // Group focus with widened filter notice
    const widenedProjection: GraphProjectionResult = {
      ...sample.projection,
      scopeFilterWidenedForGroup: {
        groupId: "space-bath",
        groupType: "space",
        groupTitle: "Primary Bath",
      },
    };
    const groupFocus: FocusHighlight = {
      focusId: "space-bath",
      focusKind: "group",
      focusEntityType: "space",
      focusTitle: "Primary Bath",
      nodeRoles: new Map<EntityId, FocusNodeRole>([
        ["task-quote", "focused"],
        ["deliv-shower", "focused"],
      ]),
      highlightedEdgeIds: new Set(),
      memberIds: ["task-quote", "deliv-shower"],
      upstreamRootIds: ["gate-permit"],
      downstreamImmediateIds: [],
      downstreamPartialIds: [],
      externalBlockerCount: 1,
      externalDownstreamCount: 0,
    };

    rerender(
      <GraphToolbar
        {...makeToolbarProps({
          projection: widenedProjection,
          focusHighlight: groupFocus,
          onFilterToGroup,
          onClearScopeFilters,
        })}
      />,
    );

    expect(screen.getByText(/2 items · 1 external blocker/i)).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: /Filter to this/i }));
    expect(onFilterToGroup).toHaveBeenCalledWith("space-bath");
    fireEvent.click(screen.getByRole("button", { name: /^Clear filter$/i }));
    expect(onClearScopeFilters).toHaveBeenCalledTimes(1);
  });
});

describe("GraphCanvas (AC-3, AC-4, AC-5, AC-7, AC-9)", () => {
  it("never re-runs Dagre layout on Focus, Bottlenecks, Drawer, or pinnedCompletedId updates (AC-4)", () => {
    const layoutSpy = vi.spyOn(graphLayout, "computeGraphLayout");
    const props = makeCanvasProps();

    const { rerender } = render(<GraphCanvas {...props} />);
    expect(layoutSpy).toHaveBeenCalledTimes(1);

    // Focus change -> zero re-layout
    rerender(
      <GraphCanvas
        {...props}
        focusHighlight={{
          focusId: "gate-permit",
          focusKind: "single",
          focusEntityType: "gate",
          focusTitle: "City Permit Approved",
          nodeRoles: new Map<EntityId, FocusNodeRole>([["gate-permit", "focused"]]),
          highlightedEdgeIds: new Set(),
          memberIds: ["gate-permit"],
          upstreamRootIds: [],
          downstreamImmediateIds: ["task-quote"],
          downstreamPartialIds: [],
          externalBlockerCount: 0,
          externalDownstreamCount: 1,
        }}
      />,
    );
    expect(layoutSpy).toHaveBeenCalledTimes(1);

    // Bottlenecks toggle + Drawer open + pinnedCompletedId -> zero re-layout
    rerender(
      <GraphCanvas
        {...props}
        filters={makeDefaultFilters({ highlightBottlenecks: true })}
        isDrawerOpen={true}
        drawerStackLength={1}
        pinnedCompletedId="gate-permit"
      />,
    );
    expect(layoutSpy).toHaveBeenCalledTimes(1);
  });

  it("defaults MiniMap OFF when < 12 nodes and ON for Desktop when >= 12 nodes (AC-7)", () => {
    const smallProps = makeCanvasProps();
    const { rerender } = render(<GraphCanvas {...smallProps} />);
    expect(document.querySelector(".react-flow__minimap")).toBeNull();

    const twelveNodes = Array.from({ length: 12 }, (_, index) =>
      makeNodeViewModel(`n-${index}`, { title: `Node ${index}` }),
    );
    const largeProjection = makeProjection(twelveNodes, []);
    rerender(<GraphCanvas {...smallProps} projection={largeProjection} isDesktop={true} />);
    expect(document.querySelector(".react-flow__minimap")).not.toBeNull();

    // Mobile Map keeps MiniMap hidden by default even with >= 12 nodes
    rerender(<GraphCanvas {...smallProps} projection={largeProjection} isDesktop={false} />);
    expect(document.querySelector(".react-flow__minimap")).toBeNull();
  });

  it("enforces empty-canvas click Drawer close rules (clean single-step only) and Group Focus member click semantics", () => {
    const onClearFocus = vi.fn();
    const onCloseInspect = vi.fn();
    const onSelectFocus = vi.fn();
    const onInspectEntity = vi.fn();

    const groupFocus: FocusHighlight = {
      focusId: "space-bath",
      focusKind: "group",
      focusEntityType: "space",
      focusTitle: "Primary Bath",
      nodeRoles: new Map<EntityId, FocusNodeRole>([
        ["task-quote", "focused"],
        ["deliv-shower", "focused"],
        ["task-install", "focused"],
        ["gate-permit", "dimmed"],
      ]),
      highlightedEdgeIds: new Set(),
      memberIds: ["task-quote", "deliv-shower", "task-install"],
      upstreamRootIds: ["gate-permit"],
      downstreamImmediateIds: [],
      downstreamPartialIds: [],
      externalBlockerCount: 1,
      externalDownstreamCount: 0,
    };

    const props = makeCanvasProps({
      focusHighlight: groupFocus,
      isDrawerOpen: true,
      drawerStackLength: 1,
      isDrawerDirty: false,
      onClearFocus,
      onCloseInspect,
      onSelectFocus,
      onInspectEntity,
    });

    const { rerender } = render(<GraphCanvas {...props} />);

    // Clicking a Group Focus member inspects without exiting Group Focus
    fireEvent.click(screen.getByTestId("graph-node-card-task-quote"));
    expect(onInspectEntity).toHaveBeenCalledWith("task-quote");
    expect(onSelectFocus).not.toHaveBeenCalled();

    // Clicking a dimmed non-member switches focus AND inspects
    fireEvent.click(screen.getByTestId("graph-node-card-gate-permit"));
    expect(onSelectFocus).toHaveBeenCalledWith("gate-permit");
    expect(onInspectEntity).toHaveBeenCalledWith("gate-permit");

    // Empty pane click with dirty drawer -> clears focus, does NOT close drawer
    rerender(<GraphCanvas {...props} isDrawerDirty={true} />);
    const pane = document.querySelector(".react-flow__pane");
    expect(pane).not.toBeNull();
    if (pane) {
      fireEvent.click(pane);
    }
    expect(onClearFocus).toHaveBeenCalledTimes(1);
    expect(onCloseInspect).not.toHaveBeenCalled();

    // Empty pane click with drawer stack > 1 -> does NOT close drawer
    rerender(<GraphCanvas {...props} isDrawerDirty={false} drawerStackLength={2} />);
    if (pane) {
      fireEvent.click(pane);
    }
    expect(onCloseInspect).not.toHaveBeenCalled();

    // Empty pane click with clean single-step drawer -> closes drawer
    rerender(<GraphCanvas {...props} isDrawerDirty={false} drawerStackLength={1} />);
    if (pane) {
      fireEvent.click(pane);
    }
    expect(onCloseInspect).toHaveBeenCalledTimes(1);
  });

  it("handles keyboard navigation (ArrowLeft on inherited-blocked task jumps left, B toggles bottlenecks, layered Escape, inactive inside inputs/dialogs)", () => {
    const onUpdateFilters = vi.fn();
    const onCloseInspect = vi.fn();
    const onClearFocus = vi.fn();
    const onSelectFocus = vi.fn();
    const onInspectEntity = vi.fn();

    const focusOnInstall: FocusHighlight = {
      focusId: "task-install",
      focusKind: "single",
      focusEntityType: "task",
      focusTitle: "Install Shower Enclosure",
      nodeRoles: new Map<EntityId, FocusNodeRole>([
        ["task-install", "focused"],
        ["deliv-shower", "inherited_block_source"],
        ["task-quote", "upstream_chain"],
        ["gate-permit", "upstream_root"],
      ]),
      highlightedEdgeIds: new Set(),
      memberIds: ["task-install"],
      upstreamRootIds: ["gate-permit"],
      downstreamImmediateIds: [],
      downstreamPartialIds: [],
      externalBlockerCount: 1,
      externalDownstreamCount: 0,
    };

    const props = makeCanvasProps({
      focusHighlight: focusOnInstall,
      isDrawerOpen: true,
      drawerStackLength: 1,
      onUpdateFilters,
      onCloseInspect,
      onClearFocus,
      onSelectFocus,
      onInspectEntity,
    });

    const { rerender } = render(
      <div>
        <GraphCanvas {...props} />
        <div role="dialog" aria-label="External modal">
          <button type="button">Modal Action</button>
        </div>
      </div>,
    );

    // Shortcuts MUST be inactive inside input
    const searchInput = screen.getByRole("combobox", { name: /focus on/i });
    fireEvent.keyDown(searchInput, { key: "b" });
    expect(onUpdateFilters).not.toHaveBeenCalled();

    // Shortcuts MUST be inactive inside [role="dialog"]
    const modalBtn = screen.getByRole("button", { name: "Modal Action" });
    fireEvent.keyDown(modalBtn, { key: "b" });
    expect(onUpdateFilters).not.toHaveBeenCalled();

    // Press B on canvas -> toggles Bottlenecks
    fireEvent.keyDown(window, { key: "b" });
    expect(onUpdateFilters).toHaveBeenCalledTimes(1);

    // ArrowLeft from inherited-blocked task-install jumps left to effective upstream blocker (never rightward to deliv-shower!)
    fireEvent.keyDown(window, { key: "ArrowLeft" });
    const liveRegion = screen.getByRole("status");
    expect(liveRegion.textContent).not.toContain("Shower Enclosure");
    expect(liveRegion.textContent).toMatch(/City Permit Approved|Request Glazing Quotes/);

    // Layered Escape: open Legend -> 1st Esc closes Legend -> 2nd Esc closes Drawer -> 3rd Esc exits Focus
    fireEvent.click(screen.getByRole("button", { name: /legend/i }));
    expect(screen.getByRole("region", { name: /graph legend/i })).toBeInTheDocument();

    fireEvent.keyDown(window, { key: "Escape" });
    expect(screen.queryByRole("region", { name: /graph legend/i })).not.toBeInTheDocument();
    expect(onCloseInspect).not.toHaveBeenCalled();
    expect(onClearFocus).not.toHaveBeenCalled();

    fireEvent.keyDown(window, { key: "Escape" });
    expect(onCloseInspect).toHaveBeenCalledTimes(1);
    expect(onClearFocus).not.toHaveBeenCalled();

    rerender(
      <div>
        <GraphCanvas {...props} isDrawerOpen={false} />
      </div>,
    );
    fireEvent.keyDown(window, { key: "Escape" });
    expect(onClearFocus).toHaveBeenCalledTimes(1);
  });

  it("renders zero-match empty state with Clear filters button (AC-3)", () => {
    const onClearScopeFilters = vi.fn();
    const emptyProjection = makeProjection([], [], {
      counts: {
        visibleCount: 0,
        totalBlockableCount: 5,
        hiddenResolvedCount: 0,
        hiddenDeferredCount: 0,
        hiddenStandaloneCount: 0,
        hiddenOutOfScopeCount: 5,
        activeScopeFilterCount: 1,
      },
    });

    render(
      <GraphCanvas
        {...makeCanvasProps({
          projection: emptyProjection,
          filters: makeDefaultFilters({ spaceIds: ["space-kitchen"] }),
          onClearScopeFilters,
        })}
      />,
    );

    expect(screen.getByText(/No items match these filters/i)).toBeInTheDocument();
    const clearButtons = screen.getAllByRole("button", { name: /Clear filters/i });
    fireEvent.click(clearButtons[clearButtons.length - 1] as HTMLElement);
    expect(onClearScopeFilters).toHaveBeenCalledTimes(1);
  });

  it("renders Mobile Map mode with 1-row bar, >25 density banner, Bottom Node Preview Bar, and shifted 44px controls (AC-9)", () => {
    const onSwitchToChain = vi.fn();
    const onSelectFocus = vi.fn();
    const onInspectEntity = vi.fn();

    const manyNodes = Array.from({ length: 26 }, (_, index) =>
      makeNodeViewModel(`m-${index}`, {
        title: `Mobile Item ${index}`,
        impactBadgeKind: index === 0 ? "unlocks" : "none",
        impactBadgeCount: index === 0 ? 3 : 0,
        blastRadius:
          index === 0
            ? {
                immediately_unblocks_ids: ["m-1", "m-2"],
                partially_unblocks_ids: ["m-3"],
                downstream_ids: ["m-1", "m-2", "m-3"],
                total: 3,
              }
            : {
                immediately_unblocks_ids: [],
                partially_unblocks_ids: [],
                downstream_ids: [],
                total: 0,
              },
      }),
    );
    const largeProjection = makeProjection(manyNodes, []);

    render(
      <GraphCanvas
        {...makeCanvasProps({
          projection: largeProjection,
          isDesktop: false,
          hasRefinementBar: true,
          onSwitchToChain,
          onSelectFocus,
          onInspectEntity,
        })}
      />,
    );

    // 1-row top bar controls
    const topBar = screen.getByRole("toolbar", { name: /mobile map controls/i });
    expect(within(topBar).getByRole("button", { name: /← Chain/i })).toBeInTheDocument();
    expect(within(topBar).getByRole("button", { name: /Filters \(0\)/i })).toBeInTheDocument();
    expect(within(topBar).getByRole("button", { name: /^Bottlenecks$/i })).toBeInTheDocument();
    expect(within(topBar).getByRole("button", { name: /Display and legend/i })).toBeInTheDocument();

    // >25 density banner
    expect(
      screen.getByText(/Showing 26 items — filter by room or switch back to Chain/i),
    ).toBeInTheDocument();

    // Tapping a node opens Bottom Node Preview Bar instead of calling onInspectEntity directly
    fireEvent.click(screen.getByTestId("graph-node-card-m-0"));
    expect(onSelectFocus).toHaveBeenCalledWith("m-0");
    expect(onInspectEntity).not.toHaveBeenCalled();

    const previewBar = screen.getByTestId("mobile-node-preview-bar");
    expect(within(previewBar).getByText("Mobile Item 0")).toBeInTheDocument();
    expect(within(previewBar).getByText("Unlocks 3")).toBeInTheDocument();

    // Floating zoom controls reflect both preview bar & refinement bar offsets
    const zoomControls = screen.getByTestId("graph-zoom-controls");
    expect(zoomControls).toHaveAttribute("data-has-preview", "true");
    expect(zoomControls).toHaveAttribute("data-has-refinement", "true");

    // Tapping Details & Links opens full drawer
    fireEvent.click(within(previewBar).getByRole("button", { name: /Details & Links/i }));
    expect(onInspectEntity).toHaveBeenCalledWith("m-0");

    // Tapping Open in Chain switches back to Chain
    fireEvent.click(within(previewBar).getByRole("button", { name: /Open in Chain/i }));
    expect(onSwitchToChain).toHaveBeenCalledTimes(1);
  });

  it("supports Mobile Map bottom sheets (Filters, Bottlenecks with All | Needs my action + Highlight on Map, Display & Legend) and Group Focus preview bar", () => {
    const onUpdateFilters = vi.fn();
    const onSelectFocus = vi.fn();
    const onClearFocus = vi.fn();

    const groupFocus: FocusHighlight = {
      focusId: "space-bath",
      focusKind: "group",
      focusEntityType: "space",
      focusTitle: "Primary Bath",
      nodeRoles: new Map<EntityId, FocusNodeRole>([
        ["task-quote", "focused"],
        ["deliv-shower", "focused"],
        ["task-install", "focused"],
        ["gate-permit", "upstream_root"],
      ]),
      highlightedEdgeIds: new Set(),
      memberIds: ["task-quote", "deliv-shower", "task-install"],
      upstreamRootIds: ["gate-permit"],
      downstreamImmediateIds: [],
      downstreamPartialIds: [],
      externalBlockerCount: 1,
      externalDownstreamCount: 0,
    };

    render(
      <GraphCanvas
        {...makeCanvasProps({
          isDesktop: false,
          focusHighlight: groupFocus,
          onUpdateFilters,
          onSelectFocus,
          onClearFocus,
        })}
      />,
    );

    // Persistent Exit Focus chip when focused on Mobile Map
    fireEvent.click(screen.getByRole("button", { name: /Exit Focus/i }));
    expect(onClearFocus).toHaveBeenCalledTimes(1);

    // Tapping member card in Group Focus shows preview bar with Focus only this button
    fireEvent.click(screen.getByTestId("graph-node-card-task-quote"));
    const previewBar = screen.getByTestId("mobile-node-preview-bar");
    fireEvent.click(within(previewBar).getByRole("button", { name: /Focus only this/i }));
    expect(onSelectFocus).toHaveBeenCalledWith("task-quote");

    // Open Filters sheet and toggle Space filter
    const topBar = screen.getByRole("toolbar", { name: /mobile map controls/i });
    fireEvent.click(within(topBar).getByRole("button", { name: /Filters/i }));
    const sheet = screen.getByRole("region", { name: /mobile map sheet/i });
    fireEvent.click(within(sheet).getByLabelText("Kitchen"));
    expect(onUpdateFilters).toHaveBeenCalledTimes(1);
    fireEvent.keyDown(window, { key: "Escape" });
    expect(screen.queryByRole("region", { name: /mobile map sheet/i })).not.toBeInTheDocument();

    // Open Bottlenecks sheet -> toggle Highlight on Map & Needs my action
    fireEvent.click(within(topBar).getByRole("button", { name: /^Bottlenecks$/i }));
    const bSheet = screen.getByRole("region", { name: /mobile map sheet/i });
    fireEvent.click(within(bSheet).getByLabelText(/Highlight on Map/i));
    fireEvent.click(within(bSheet).getByRole("button", { name: /Needs my action/i }));
    expect(within(bSheet).getByText("City Permit Approved")).toBeInTheDocument();
    expect(within(bSheet).queryByText("Request Glazing Quotes")).not.toBeInTheDocument();
    fireEvent.click(within(bSheet).getByRole("button", { name: /City Permit Approved/i }));
    expect(onSelectFocus).toHaveBeenCalledWith("gate-permit");

    // Open Display & Legend sheet
    fireEvent.click(within(topBar).getByRole("button", { name: /Display and legend/i }));
    const dSheet = screen.getByRole("region", { name: /mobile map sheet/i });
    expect(within(dSheet).getByText("Showing 4 of 5")).toBeInTheDocument();
    expect(within(dSheet).getByText("Pushes Gate")).toBeInTheDocument();
    fireEvent.click(within(dSheet).getByLabelText(/Show Resolved/i));
    expect(onUpdateFilters).toHaveBeenCalled();
  });

  it("renders standalone shelf divider without shifting connected positions and supports reduced-motion zoom/fit & MiniMap toggle", () => {
    const matchMediaSpy = vi.fn().mockImplementation((query: string) => ({
      matches: query === "(prefers-reduced-motion: reduce)",
      media: query,
      onchange: null,
      addListener: vi.fn(),
      removeListener: vi.fn(),
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
      dispatchEvent: vi.fn(),
    }));
    vi.stubGlobal("matchMedia", matchMediaSpy);

    const sample = makeSampleProjection();
    const standaloneNode = makeNodeViewModel("task-standalone", {
      title: "Order Cabinet Pulls",
      isStandalone: true,
    });
    const projectionWithShelf = makeProjection(
      [...sample.projection.nodes, standaloneNode],
      sample.projection.edges,
      {
        counts: {
          ...sample.projection.counts,
          visibleCount: 5,
          hiddenStandaloneCount: 0,
        },
      },
    );

    render(
      <GraphCanvas
        {...makeCanvasProps({
          projection: projectionWithShelf,
          filters: makeDefaultFilters({ showStandalone: true }),
        })}
      />,
    );

    // Shelf divider rendered and Jump to shelf button visible
    expect(screen.getByText("Standalone items (no dependencies)")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: /Jump to shelf \(1\)/i }));

    // Toggle MiniMap ON manually
    const mapBtn = screen.getByRole("button", { name: /Toggle minimap/i });
    expect(document.querySelector(".react-flow__minimap")).toBeNull();
    fireEvent.click(mapBtn);
    expect(document.querySelector(".react-flow__minimap")).not.toBeNull();

    // Keyboard zoom & fit controls + Enter activation
    fireEvent.keyDown(window, { key: "+" });
    fireEvent.keyDown(window, { key: "-" });
    fireEvent.keyDown(window, { key: "0" });
    fireEvent.keyDown(window, { key: "ArrowRight" });
    fireEvent.keyDown(window, { key: "Enter" });
    expect(matchMediaSpy).toHaveBeenCalledWith("(prefers-reduced-motion: reduce)");

    // Zoom control buttons
    fireEvent.click(screen.getByRole("button", { name: "Zoom in" }));
    fireEvent.click(screen.getByRole("button", { name: "Zoom out" }));
    fireEvent.click(screen.getByRole("button", { name: "Fit view" }));
    vi.unstubAllGlobals();
  });

  it("renders all 4 edge styles with plain-English tooltips, handles double-click, and guards shortcuts in textarea/select/contenteditable", () => {
    const sample = makeSampleProjection();
    const onUpdateFilters = vi.fn();
    const onSelectFocus = vi.fn();
    const onCloseInspect = vi.fn();
    const onClearFocus = vi.fn();

    const extraEdges: GraphEdgeViewModel[] = [
      ...sample.projection.edges,
      {
        id: "advances:task-quote->gate-permit",
        source: "task-quote",
        target: "gate-permit",
        kind: "advances",
        legendLabel: "Pushes Gate",
        tooltipText:
          "“Request Glazing Quotes” pushes Gate “City Permit Approved” (stays unblocked while Gate is locked)",
        isSourceResolved: false,
        carriesInheritedBlock: false,
      },
      {
        id: "parent_of:task-install->task-quote",
        source: "task-install",
        target: "task-quote",
        kind: "parent_of",
        legendLabel: "Part of",
        tooltipText: "“Install Shower Enclosure” is part of “Request Glazing Quotes”",
        isSourceResolved: false,
        carriesInheritedBlock: false,
      },
    ];

    const projectionWithAllEdges = makeProjection(sample.projection.nodes, extraEdges, {
      counts: sample.projection.counts,
    });

    render(
      <div>
        <GraphCanvas
          {...makeCanvasProps({
            projection: projectionWithAllEdges,
            isDrawerOpen: true,
            drawerStackLength: 1,
            onUpdateFilters,
            onSelectFocus,
            onCloseInspect,
            onClearFocus,
          })}
        />
        <textarea aria-label="Draft notes" />
        <select aria-label="Status picker">
          <option value="todo">Todo</option>
        </select>
        <div contentEditable={true} data-testid="rich-editor" />
      </div>,
    );

    // Shortcuts must stay inactive in textarea, select, and contenteditable
    fireEvent.keyDown(screen.getByLabelText("Draft notes"), { key: "b" });
    fireEvent.keyDown(screen.getByLabelText("Status picker"), { key: "b" });
    fireEvent.keyDown(screen.getByTestId("rich-editor"), { key: "b" });
    expect(onUpdateFilters).not.toHaveBeenCalled();

    // Bundle, Gate, Contact filter popovers + capture-phase Escape closes popover before drawer
    fireEvent.click(screen.getByRole("button", { name: /^Bundle/i }));
    fireEvent.click(screen.getByLabelText("Glazing Package"));
    expect(onUpdateFilters).toHaveBeenCalledTimes(1);
    fireEvent.keyDown(window, { key: "Escape" });
    expect(screen.queryByRole("region", { name: /bundle filter/i })).not.toBeInTheDocument();
    expect(onCloseInspect).not.toHaveBeenCalled();

    fireEvent.click(screen.getByRole("button", { name: /^Gate/i }));
    fireEvent.click(screen.getByLabelText("City Permit Approved"));
    fireEvent.click(screen.getByRole("button", { name: /^Contact/i }));
    fireEvent.click(screen.getByLabelText("Apex Glazing"));
    expect(onUpdateFilters).toHaveBeenCalledTimes(3);
    fireEvent.keyDown(window, { key: "Escape" });
    expect(screen.queryByRole("region", { name: /contact filter/i })).not.toBeInTheDocument();

    // Double-click focuses node without drag capability
    const nodeCard = screen.getByTestId("graph-node-card-gate-permit");
    const rfNode = nodeCard.closest(".react-flow__node");
    expect(rfNode).not.toBeNull();
    expect(rfNode?.classList.contains("draggable")).toBe(false);
    fireEvent.doubleClick(nodeCard);
    expect(onSelectFocus).toHaveBeenCalledWith("gate-permit");

    // Hover & click an edge renders plain-English tooltip
    const firstEdge = document.querySelector(".react-flow__edge");
    expect(firstEdge).not.toBeNull();
    if (firstEdge !== null) {
      fireEvent.mouseEnter(firstEdge);
      expect(screen.getByTestId("graph-edge-tooltip")).toBeInTheDocument();
      fireEvent.mouseLeave(firstEdge);
      expect(screen.queryByTestId("graph-edge-tooltip")).not.toBeInTheDocument();

      fireEvent.click(firstEdge);
      expect(screen.getByTestId("graph-edge-tooltip")).toBeInTheDocument();
      fireEvent.keyDown(window, { key: "Escape" });
      expect(screen.queryByTestId("graph-edge-tooltip")).not.toBeInTheDocument();
    }
  });

  it("closes Legend in capture phase before an already-mounted Drawer Escape listener and never bypasses isDrawerDirty (PR #67 regression)", () => {
    const onCloseInspect = vi.fn();
    const onClearFocus = vi.fn();
    const drawerEscapeSpy = vi.fn();

    // Register a bubble-phase listener simulating EntityInspectionDrawer mounted BEFORE Legend opens
    window.addEventListener("keydown", drawerEscapeSpy);
    try {
      const focusOnGate: FocusHighlight = {
        focusId: "gate-permit",
        focusKind: "single",
        focusEntityType: "gate",
        focusTitle: "City Permit Approved",
        nodeRoles: new Map<EntityId, FocusNodeRole>([["gate-permit", "focused"]]),
        highlightedEdgeIds: new Set(),
        memberIds: ["gate-permit"],
        upstreamRootIds: [],
        downstreamImmediateIds: ["task-quote"],
        downstreamPartialIds: [],
        externalBlockerCount: 0,
        externalDownstreamCount: 1,
      };

      render(
        <GraphCanvas
          {...makeCanvasProps({
            focusHighlight: focusOnGate,
            isDrawerOpen: true,
            drawerStackLength: 1,
            isDrawerDirty: true,
            onCloseInspect,
            onClearFocus,
          })}
        />,
      );

      // Open Legend AFTER drawer listener is already mounted
      fireEvent.click(screen.getByRole("button", { name: /legend/i }));
      expect(screen.getByRole("region", { name: /graph legend/i })).toBeInTheDocument();

      // 1st Escape: capture-phase closes Legend and stops propagation before Drawer listener runs
      fireEvent.keyDown(window, { key: "Escape" });
      expect(screen.queryByRole("region", { name: /graph legend/i })).not.toBeInTheDocument();
      expect(drawerEscapeSpy).not.toHaveBeenCalled();
      expect(onCloseInspect).not.toHaveBeenCalled();
      expect(onClearFocus).not.toHaveBeenCalled();

      // 2nd Escape with isDrawerDirty=true: must NOT call onCloseInspect or onClearFocus
      fireEvent.keyDown(window, { key: "Escape" });
      expect(onCloseInspect).not.toHaveBeenCalled();
      expect(onClearFocus).not.toHaveBeenCalled();
    } finally {
      window.removeEventListener("keydown", drawerEscapeSpy);
    }
  });

  it("displays Wait date status instead of Not blocked for upcoming_date Gates in Focus Context Bar and applies boundary styling (PR #67 regression)", () => {
    const sample = makeSampleProjection();
    const waitDateGate = makeNodeViewModel("gate-permit", {
      entityType: "gate",
      title: "Warranty Window Opens",
      visualState: "upcoming_date",
      statusLabel: "Wait date · Jul 10",
      waitDateLabel: "Jul 10",
      scopeRole: "boundary",
      primarySpaceLabel: "Kitchen",
      blastRadius: {
        immediately_unblocks_ids: ["task-quote"],
        partially_unblocks_ids: [],
        downstream_ids: ["task-quote"],
        total: 1,
      },
      impactBadgeKind: "unlocks",
      impactBadgeCount: 1,
    });

    const projectionWithWaitGate = makeProjection([waitDateGate], [], {
      counts: {
        ...sample.projection.counts,
        visibleCount: 1,
      },
    });

    const focusWaitGate: FocusHighlight = {
      focusId: "gate-permit",
      focusKind: "single",
      focusEntityType: "gate",
      focusTitle: "Warranty Window Opens",
      nodeRoles: new Map<EntityId, FocusNodeRole>([["gate-permit", "focused"]]),
      highlightedEdgeIds: new Set(),
      memberIds: ["gate-permit"],
      upstreamRootIds: [],
      downstreamImmediateIds: ["task-quote"],
      downstreamPartialIds: [],
      externalBlockerCount: 0,
      externalDownstreamCount: 1,
    };

    render(
      <GraphCanvas
        {...makeCanvasProps({
          projection: projectionWithWaitGate,
          focusHighlight: focusWaitGate,
        })}
      />,
    );

    const focusBar = screen.getByRole("region", { name: /focus context bar/i });
    expect(within(focusBar).getByText(/Wait date · Jul 10/i)).toBeInTheDocument();
    expect(within(focusBar).queryByText(/Not blocked/i)).not.toBeInTheDocument();

    const boundaryCard = screen.getByTestId("graph-node-card-gate-permit");
    expect(boundaryCard).toHaveAttribute("data-scope-role", "boundary");
    expect(boundaryCard.className).toMatch(/nodeCardBoundary/);
  });
});

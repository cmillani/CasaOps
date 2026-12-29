import { fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { type CasaOpsGraph, createEmptyGraph } from "../../domain";
import { DEFAULT_NOW, DEFAULT_TODAY } from "../../test/domainFixtures";
import { createMockAppContext, mockViewport } from "../../test/uiTestHelpers";
import { CasaOpsAppContext } from "../state/context";
import { QueueRow } from "./QueueRow";

function buildGraphForQueueRow(): CasaOpsGraph {
  const graph = createEmptyGraph();
  const ts = DEFAULT_NOW;

  return {
    ...graph,
    spaces: {
      sp_home: {
        id: "sp_home",
        title: "Kitchen",
        parent_id: null,
        description: "",
        created_at: ts,
        updated_at: ts,
      },
    },
    bundles: {
      bn_tile: {
        id: "bn_tile",
        title: "Tile Bundle",
        description: "",
        kind: "vendor_quote",
        notes: "",
        created_at: ts,
        updated_at: ts,
      },
    },
    gates: {
      gt_permit: {
        id: "gt_permit",
        title: "Permit Signoff",
        status: "locked",
        priority: "P1",
        ball_in_court: "external",
        parent_id: null,
        unlock_date: null,
        follow_up_date: "2026-04-07",
        description: "",
        created_at: ts,
        updated_at: ts,
      },
    },
    deliverables: {
      dl_counters: {
        id: "dl_counters",
        title: "Quartz Counters",
        status: "planned",
        priority: "P1",
        description: "",
        created_at: ts,
        updated_at: ts,
      },
    },
    tasks: {
      tk_parent: {
        id: "tk_parent",
        title: "Countertop Prep",
        status: "todo",
        priority: "P2",
        execution_type: "diy",
        ball_in_court: "me",
        parent_id: null,
        follow_up_date: null,
        scheduled_date: null,
        description: "",
        created_at: ts,
        updated_at: ts,
      },
      tk_main: {
        id: "tk_main",
        title: "Submit measurements",
        status: "in_progress",
        priority: "P2",
        execution_type: null,
        ball_in_court: "me",
        parent_id: "tk_parent",
        follow_up_date: "2026-04-12",
        scheduled_date: null,
        description: "",
        created_at: ts,
        updated_at: ts,
      },
      tk_single_unblocker: {
        id: "tk_single_unblocker",
        title: "Pick grout sample",
        status: "todo",
        priority: "P2",
        execution_type: "diy",
        ball_in_court: "me",
        parent_id: null,
        follow_up_date: null,
        scheduled_date: null,
        description: "",
        created_at: ts,
        updated_at: ts,
      },
      tk_downstream_1: {
        id: "tk_downstream_1",
        title: "Install sink",
        status: "todo",
        priority: "P1",
        execution_type: "vendor",
        ball_in_court: "me",
        parent_id: null,
        follow_up_date: null,
        scheduled_date: null,
        description: "",
        created_at: ts,
        updated_at: ts,
      },
    },
    edges: {
      depends_on: [{ from_id: "tk_downstream_1", to_id: "tk_single_unblocker" }],
      advances: [{ task_id: "tk_main", gate_id: "gt_permit" }],
      fulfills: [{ task_id: "tk_main", deliverable_id: "dl_counters" }],
      in_space: [{ entity_id: "tk_main", space_id: "sp_home" }],
      in_bundle: [{ entity_id: "tk_main", bundle_id: "bn_tile" }],
      has_contact: [],
      targets: [],
    },
  };
}

describe("QueueRow", () => {
  let restoreViewport: (() => void) | null = null;

  afterEach(() => {
    restoreViewport?.();
    restoreViewport = null;
  });

  it("renders priority elevation, TBD execution type, In Progress indicator, Unlocks threshold, and stops propagation on actions", () => {
    restoreViewport = mockViewport("desktop");
    const graph = buildGraphForQueueRow();
    const inspectEntity = vi.fn();
    const onDone = vi.fn();
    const ctx = createMockAppContext({
      graph,
      today: DEFAULT_TODAY,
      inspectEntity,
    });

    const { rerender } = render(
      <CasaOpsAppContext.Provider value={ctx}>
        <QueueRow
          entityId="tk_main"
          dateContext="do-now"
          actions={
            <button type="button" onClick={onDone}>
              Done
            </button>
          }
        />
      </CasaOpsAppContext.Provider>,
    );

    const priorityBadge = screen.getByText("P1 · raised");
    expect(priorityBadge).toBeInTheDocument();
    expect(priorityBadge).toHaveAttribute("aria-label", "P1 — High · Elevated by Quartz Counters");
    expect(priorityBadge).toHaveAttribute("title", "P1 — High · Elevated by Quartz Counters");
    expect(screen.getByText("TBD")).toBeInTheDocument();
    expect(screen.getByText("In Progress")).toBeInTheDocument();
    expect(screen.getByText("Submit measurements")).toBeInTheDocument();

    // Clicking action stops propagation and does not inspect entity
    fireEvent.click(screen.getByRole("button", { name: "Done" }));
    expect(onDone).toHaveBeenCalledTimes(1);
    expect(inspectEntity).not.toHaveBeenCalled();

    // Clicking title/body inspects entity
    fireEvent.click(screen.getByText("Submit measurements"));
    expect(inspectEntity).toHaveBeenCalledWith("tk_main");

    // Verify Unlocks 1 threshold on a task with blast_radius.total === 1
    rerender(
      <CasaOpsAppContext.Provider value={ctx}>
        <QueueRow entityId="tk_single_unblocker" actions={null} />
      </CasaOpsAppContext.Provider>,
    );
    expect(screen.queryByText("Unlocks 1")).not.toBeInTheDocument();

    rerender(
      <CasaOpsAppContext.Provider value={ctx}>
        <QueueRow entityId="tk_single_unblocker" showUnlockSingle actions={null} />
      </CasaOpsAppContext.Provider>,
    );
    expect(screen.getByText("Unlocks 1")).toBeInTheDocument();
  });

  it("prioritizes breadcrumbs in strict order and caps at 2 on mobile vs 3 on desktop", () => {
    restoreViewport = mockViewport("mobile");
    const graph = buildGraphForQueueRow();
    const inspectEntity = vi.fn();
    const ctx = createMockAppContext({
      graph,
      today: DEFAULT_TODAY,
      inspectEntity,
    });

    const { unmount } = render(
      <CasaOpsAppContext.Provider value={ctx}>
        <QueueRow entityId="tk_main" actions={<button type="button">Done</button>} />
      </CasaOpsAppContext.Provider>,
    );

    // 5 total breadcrumbs: Pushes, Part of, Delivers, Space, Bundle
    // Mobile cap = 2 => Pushes + Part of + "+3"
    expect(screen.getByRole("button", { name: "Pushes: Permit Signoff" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Part of: Countertop Prep" })).toBeInTheDocument();
    expect(
      screen.queryByRole("button", { name: "Delivers: Quartz Counters" }),
    ).not.toBeInTheDocument();
    expect(screen.getByText("+3")).toBeInTheDocument();

    // Clicking breadcrumb inspects that entity without triggering row inspect
    fireEvent.click(screen.getByRole("button", { name: "Pushes: Permit Signoff" }));
    expect(inspectEntity).toHaveBeenCalledTimes(1);
    expect(inspectEntity).toHaveBeenCalledWith("gt_permit");

    unmount();
    restoreViewport();

    // Desktop cap = 3 => Pushes + Part of + Delivers + "+2"
    restoreViewport = mockViewport("desktop");
    render(
      <CasaOpsAppContext.Provider value={ctx}>
        <QueueRow entityId="tk_main" actions={<button type="button">Done</button>} />
      </CasaOpsAppContext.Provider>,
    );

    expect(screen.getByRole("button", { name: "Pushes: Permit Signoff" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Part of: Countertop Prep" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Delivers: Quartz Counters" })).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Kitchen" })).not.toBeInTheDocument();
    expect(screen.getByText("+2")).toBeInTheDocument();
  });

  it("shows delegated gate overdue chip in waiting context when overdue solely via pushed gate", () => {
    restoreViewport = mockViewport("desktop");
    const graph = buildGraphForQueueRow();
    const baseMain = graph.tasks.tk_main;
    if (baseMain === undefined) {
      throw new Error("Expected tk_main fixture");
    }
    const waitingGraph: CasaOpsGraph = {
      ...graph,
      tasks: {
        ...graph.tasks,
        tk_main: {
          ...baseMain,
          ball_in_court: "external",
          follow_up_date: null,
        },
      },
    };
    const ctx = createMockAppContext({
      graph: waitingGraph,
      today: "2026-04-10",
    });

    render(
      <CasaOpsAppContext.Provider value={ctx}>
        <QueueRow
          entityId="tk_main"
          dateContext="waiting"
          actions={<button type="button">My Turn</button>}
        />
      </CasaOpsAppContext.Provider>,
    );

    expect(screen.getByText("Overdue 3d · via Permit Signoff")).toBeInTheDocument();
  });

  it("returns null for an unknown entity id", () => {
    const ctx = createMockAppContext();
    const { container } = render(
      <CasaOpsAppContext.Provider value={ctx}>
        <QueueRow entityId="does_not_exist" actions={null} />
      </CasaOpsAppContext.Provider>,
    );
    expect(container.firstChild).toBeNull();
  });
});

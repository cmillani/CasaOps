import { fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { type CasaOpsGraph, createEmptyGraph } from "../../domain";
import { DEFAULT_NOW } from "../../test/domainFixtures";
import { createMockAppContext, mockViewport } from "../../test/uiTestHelpers";
import { CasaOpsAppContext } from "../state/context";
import { DEFAULT_FOCUS_SESSION_STATE } from "./filters";
import { WaitingSegment } from "./WaitingSegment";

function buildWaitingGraph(): CasaOpsGraph {
  const ts = DEFAULT_NOW;
  return {
    ...createEmptyGraph(),
    bundles: {
      bn_hvac: {
        id: "bn_hvac",
        title: "HVAC Bundle",
        description: "",
        kind: "vendor_quote",
        notes: "",
        created_at: ts,
        updated_at: ts,
      },
      bn_paint: {
        id: "bn_paint",
        title: "Paint Quotes",
        description: "",
        kind: "vendor_quote",
        notes: "",
        created_at: ts,
        updated_at: ts,
      },
    },
    contacts: {
      ct_dana: {
        id: "ct_dana",
        name: "Dana Cruz",
        role_or_trade: "HVAC Tech",
        phone: "+1 555 200 3000",
        email: "",
        notes: "",
        created_at: ts,
        updated_at: ts,
      },
      ct_p1: {
        id: "ct_p1",
        name: "Chris Park",
        role_or_trade: "Painter",
        phone: "+1 555 200 4000",
        email: "",
        notes: "",
        created_at: ts,
        updated_at: ts,
      },
      ct_p2: {
        id: "ct_p2",
        name: "Riley Chen",
        role_or_trade: "Painter",
        phone: "+1 555 200 5000",
        email: "",
        notes: "",
        created_at: ts,
        updated_at: ts,
      },
    },
    gates: {
      gt_delegated: {
        id: "gt_delegated",
        title: "City Inspection",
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
      gt_both_gate: {
        id: "gt_both_gate",
        title: "HOA Approval",
        status: "locked",
        priority: "P2",
        ball_in_court: "external",
        parent_id: null,
        unlock_date: null,
        follow_up_date: "2026-04-08",
        description: "",
        created_at: ts,
        updated_at: ts,
      },
      gt_upcoming_umbrella: {
        id: "gt_upcoming_umbrella",
        title: "Move-In Window",
        status: "locked",
        priority: "P1",
        ball_in_court: "none",
        parent_id: null,
        unlock_date: "2026-04-22",
        follow_up_date: null,
        description: "",
        created_at: ts,
        updated_at: ts,
      },
      gt_sub_locked: {
        id: "gt_sub_locked",
        title: "Floors Cured",
        status: "locked",
        priority: "P2",
        ball_in_court: "none",
        parent_id: "gt_upcoming_umbrella",
        unlock_date: "2026-04-20",
        follow_up_date: null,
        description: "",
        created_at: ts,
        updated_at: ts,
      },
      gt_passive: {
        id: "gt_passive",
        title: "Utility Meter Upgrade",
        status: "locked",
        priority: "P2",
        ball_in_court: "none",
        parent_id: null,
        unlock_date: null,
        follow_up_date: "2026-04-06",
        description: "",
        created_at: ts,
        updated_at: ts,
      },
    },
    tasks: {
      tk_delegated_only: {
        id: "tk_delegated_only",
        title: "Follow up on inspection",
        status: "todo",
        priority: "P2",
        execution_type: "outreach",
        ball_in_court: "external",
        parent_id: null,
        follow_up_date: null,
        scheduled_date: null,
        recurrence: null,
        description: "",
        created_at: ts,
        updated_at: ts,
      },
      tk_both_overdue: {
        id: "tk_both_overdue",
        title: "Confirm exterior color",
        status: "todo",
        priority: "P2",
        execution_type: "outreach",
        ball_in_court: "external",
        parent_id: null,
        follow_up_date: "2026-04-09",
        scheduled_date: null,
        recurrence: null,
        description: "",
        created_at: ts,
        updated_at: ts,
      },
      tk_no_contact: {
        id: "tk_no_contact",
        title: "Await dumpster pickup",
        status: "todo",
        priority: "P3",
        execution_type: "vendor",
        ball_in_court: "external",
        parent_id: null,
        follow_up_date: "2026-04-14",
        scheduled_date: null,
        recurrence: null,
        description: "",
        created_at: ts,
        updated_at: ts,
      },
    },
    edges: {
      depends_on: [],
      advances: [
        { task_id: "tk_delegated_only", gate_id: "gt_delegated" },
        { task_id: "tk_both_overdue", gate_id: "gt_both_gate" },
      ],
      fulfills: [],
      in_space: [],
      in_bundle: [
        { entity_id: "tk_delegated_only", bundle_id: "bn_hvac" },
        { entity_id: "tk_both_overdue", bundle_id: "bn_paint" },
      ],
      has_contact: [
        { entity_id: "bn_hvac", contact_id: "ct_dana", role: "selected" },
        { entity_id: "bn_paint", contact_id: "ct_p1", role: "candidate" },
        { entity_id: "bn_paint", contact_id: "ct_p2", role: "candidate" },
      ],
      targets: [],
    },
  };
}

describe("WaitingSegment", () => {
  let restoreViewport: (() => void) | null = null;

  afterEach(() => {
    restoreViewport?.();
    restoreViewport = null;
  });

  it("handles delegated single-gate Check-In, multi-target atomic Check-In, and contact fallbacks", () => {
    restoreViewport = mockViewport("desktop");
    const graph = buildWaitingGraph();
    const updateCheckInDates = vi.fn(async () => true);
    const takeTurnEntity = vi.fn(async () => true);
    const inspectEntity = vi.fn();
    const onOpenQuickContact = vi.fn();

    const ctx = createMockAppContext({
      graph,
      today: "2026-04-10",
      updateCheckInDates,
      takeTurnEntity,
      inspectEntity,
    });

    render(
      <CasaOpsAppContext.Provider value={ctx}>
        <WaitingSegment onOpenQuickContact={onOpenQuickContact} />
      </CasaOpsAppContext.Provider>,
    );

    // Delegated-only overdue row
    const delegatedRow = screen
      .getByText("Follow up on inspection")
      .closest("[data-entity-id]") as HTMLElement;
    expect(within(delegatedRow).getByText("Overdue 3d · via City Inspection")).toBeInTheDocument();
    expect(within(delegatedRow).getByText("Dana Cruz · From HVAC Bundle")).toBeInTheDocument();
    expect(within(delegatedRow).queryByText("Assign contact")).not.toBeInTheDocument();

    // Check-In on single delegated gate targets gate directly
    fireEvent.click(within(delegatedRow).getByRole("button", { name: "Check-In" }));
    expect(screen.getByText("Update check-in for City Inspection")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "+2d" }));
    expect(updateCheckInDates).toHaveBeenCalledWith(
      [{ id: "gt_delegated", entityType: "gate" }],
      "2026-04-12",
    );

    // Both task and pushed gate overdue -> atomic checkboxes
    const bothRow = screen
      .getByText("Confirm exterior color")
      .closest("[data-entity-id]") as HTMLElement;
    expect(within(bothRow).getByText("2 candidate vendors in Paint Quotes")).toBeInTheDocument();
    fireEvent.click(within(bothRow).getByRole("button", { name: "Vendors (2)" }));
    expect(onOpenQuickContact).toHaveBeenCalledWith({
      entityId: "tk_both_overdue",
      entityType: "task",
    });

    fireEvent.click(within(bothRow).getByRole("button", { name: "Check-In" }));
    expect(screen.getByLabelText("This task")).toBeChecked();
    expect(screen.getByLabelText("HOA Approval")).toBeChecked();
    fireEvent.click(screen.getByRole("button", { name: "+1w" }));
    expect(updateCheckInDates).toHaveBeenCalledWith(
      [
        { id: "tk_both_overdue", entityType: "task" },
        { id: "gt_both_gate", entityType: "gate" },
      ],
      "2026-04-17",
    );

    // No-contact row shows Assign contact chip opening drawer at contacts
    const noContactRow = screen
      .getByText("Await dumpster pickup")
      .closest("[data-entity-id]") as HTMLElement;
    fireEvent.click(within(noContactRow).getByRole("button", { name: "Assign contact" }));
    expect(inspectEntity).toHaveBeenCalledWith("tk_no_contact", "contacts");

    // My Turn action
    fireEvent.click(within(noContactRow).getByRole("button", { name: "My Turn" }));
    expect(takeTurnEntity).toHaveBeenCalledWith("tk_no_contact");
  });

  it("renders Upcoming / Waiting for Date (with umbrella sub-gate cues & Unlock Early guard) and auto-expanded overdue Passive Watch", () => {
    restoreViewport = mockViewport("desktop");
    const graph = buildWaitingGraph();
    const completeOrUnlock = vi.fn(async () => true);

    const ctx = createMockAppContext({
      graph,
      today: "2026-04-10",
      completeOrUnlock,
      focusSession: {
        ...DEFAULT_FOCUS_SESSION_STATE,
        sectionOverrides: { upcoming: true },
      },
    });

    render(
      <CasaOpsAppContext.Provider value={ctx}>
        <WaitingSegment onOpenQuickContact={vi.fn()} />
      </CasaOpsAppContext.Provider>,
    );

    // Upcoming section shows umbrella sub-gate pill and omits Unlock Early when locked sub-gates > 0
    const umbrellaRow = screen
      .getByText("Move-In Window")
      .closest("[data-entity-id]") as HTMLElement;
    expect(within(umbrellaRow).getByText("1 sub-gate left")).toBeInTheDocument();
    expect(
      within(umbrellaRow).queryByRole("button", { name: "Unlock Early" }),
    ).not.toBeInTheDocument();

    // Leaf upcoming gate (gt_sub_locked) has 0 locked sub-gates so shows Unlock Early
    const leafRow = screen.getByText("Floors Cured").closest("[data-entity-id]") as HTMLElement;
    fireEvent.click(within(leafRow).getByRole("button", { name: "Unlock Early" }));
    expect(completeOrUnlock).toHaveBeenCalledWith("gt_sub_locked");

    // Passive Watch auto-expands because gt_passive is overdue (2026-04-06 < 2026-04-10)
    expect(screen.getByText("External milestones without a follow-up task")).toBeInTheDocument();
    expect(screen.getByText("Utility Meter Upgrade")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Unlock Gate" }));
    expect(completeOrUnlock).toHaveBeenCalledWith("gt_passive");
  });

  it("attributes each multi-bundle selected contact to its owning bundle and disables Check-In buttons when 0 targets are checked", () => {
    restoreViewport = mockViewport("desktop");
    const base = buildWaitingGraph();
    const multiBundleGraph: CasaOpsGraph = {
      ...base,
      edges: {
        ...base.edges,
        in_bundle: [
          { entity_id: "tk_delegated_only", bundle_id: "bn_hvac" },
          { entity_id: "tk_delegated_only", bundle_id: "bn_paint" },
          { entity_id: "tk_both_overdue", bundle_id: "bn_paint" },
        ],
        has_contact: [
          { entity_id: "bn_hvac", contact_id: "ct_dana", role: "selected" },
          { entity_id: "bn_paint", contact_id: "ct_p1", role: "selected" },
        ],
      },
    };
    const ctx = createMockAppContext({
      graph: multiBundleGraph,
      today: "2026-04-10",
    });

    render(
      <CasaOpsAppContext.Provider value={ctx}>
        <WaitingSegment onOpenQuickContact={vi.fn()} />
      </CasaOpsAppContext.Provider>,
    );

    const delegatedRow = screen
      .getByText("Follow up on inspection")
      .closest("[data-entity-id]") as HTMLElement;
    expect(within(delegatedRow).getByText("Dana Cruz · From HVAC Bundle")).toBeInTheDocument();
    expect(within(delegatedRow).getByText("Chris Park · From Paint Quotes")).toBeInTheDocument();

    // Uncheck both Check-In targets on tk_both_overdue -> action buttons become disabled
    const bothRow = screen
      .getByText("Confirm exterior color")
      .closest("[data-entity-id]") as HTMLElement;
    fireEvent.click(within(bothRow).getByRole("button", { name: "Check-In" }));
    fireEvent.click(screen.getByLabelText("This task"));
    fireEvent.click(screen.getByLabelText("HOA Approval"));

    expect(screen.getByRole("button", { name: "+2d" })).toBeDisabled();
    expect(screen.getByRole("button", { name: "+1w" })).toBeDisabled();
    expect(screen.getByRole("button", { name: "Pick Date" })).toBeDisabled();
    expect(screen.getByRole("button", { name: "Clear" })).toBeDisabled();
  });

  it("AC-6: shows repeat schedule pill on external recurring task and wires Mark done directly to completeRecurringTask", () => {
    const graph: CasaOpsGraph = {
      ...createEmptyGraph(),
      tasks: {
        tk_rec_wait: {
          id: "tk_rec_wait",
          title: "Annual Chimney Sweep",
          status: "todo",
          priority: "P2",
          execution_type: "vendor",
          ball_in_court: "external",
          parent_id: null,
          follow_up_date: "2026-04-12",
          scheduled_date: "2026-04-15",
          recurrence: { mode: "after_completion", interval: 1, unit: "year" },
          description: "",
          created_at: DEFAULT_NOW,
          updated_at: DEFAULT_NOW,
        },
      },
    };
    const completeRecurringTask = vi.fn(async () => ({ ok: false as const, message: "noop" }));
    const completeOrUnlock = vi.fn(async () => true);

    const ctx = createMockAppContext({
      graph,
      today: "2026-04-10",
      completeRecurringTask,
      completeOrUnlock,
    });

    render(
      <CasaOpsAppContext.Provider value={ctx}>
        <WaitingSegment onOpenQuickContact={vi.fn()} />
      </CasaOpsAppContext.Provider>,
    );

    const row = screen.getByText("Annual Chimney Sweep").closest("[data-entity-id]") as HTMLElement;
    expect(within(row).getByText("Yearly after done")).toBeInTheDocument();
    expect(within(row).getByText("Scheduled · Apr 15")).toBeInTheDocument();

    fireEvent.click(within(row).getByRole("button", { name: "Mark done" }));
    expect(completeRecurringTask).toHaveBeenCalledWith("tk_rec_wait");
    expect(completeOrUnlock).not.toHaveBeenCalled();
  });
});

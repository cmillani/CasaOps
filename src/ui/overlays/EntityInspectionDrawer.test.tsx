import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  addAdvances,
  addDependency,
  addFulfills,
  addHasContact,
  addInBundle,
  addInSpace,
  addTimelineNote,
  createBundle,
  createContact,
  createDeliverable,
  createEmptyGraph,
  createGate,
  createSpace,
  createTask,
  transitionStatus,
  updateTask,
} from "../../domain";
import { createMockAppContext, mockViewport } from "../../test/uiTestHelpers";
import { CasaOpsAppContext, type CasaOpsAppContextValue } from "../state/context";
import { EntityInspectionDrawer } from "./EntityInspectionDrawer";

const NOW = "2026-04-10T10:00:00Z";
const TODAY = "2026-04-10";

function buildRichGraph() {
  let graph = createEmptyGraph();

  const s1 = createSpace(graph, { title: "Kitchen" }, { now: NOW, nextId: () => "space_1" });
  if (!s1.ok) throw new Error(s1.error.message);
  graph = s1.value.graph;

  const s2 = createSpace(
    graph,
    { title: "Pantry", parent_id: "space_1" },
    { now: NOW, nextId: () => "space_2" },
  );
  if (!s2.ok) throw new Error(s2.error.message);
  graph = s2.value.graph;

  const d1 = createDeliverable(
    graph,
    { title: "New Range Hood", priority: "P0" },
    { now: NOW, nextId: () => "deliv_1" },
  );
  if (!d1.ok) throw new Error(d1.error.message);
  graph = d1.value.graph;

  const gParent = createGate(
    graph,
    { title: "Electrical Inspection", ball_in_court: "me" },
    { now: NOW, nextId: () => "gate_parent" },
  );
  if (!gParent.ok) throw new Error(gParent.error.message);
  graph = gParent.value.graph;

  const gChild = createGate(
    graph,
    { title: "Rough-in Signoff", parent_id: "gate_parent", ball_in_court: "external" },
    { now: NOW, nextId: () => "gate_child" },
  );
  if (!gChild.ok) throw new Error(gChild.error.message);
  graph = gChild.value.graph;

  const t1 = createTask(
    graph,
    {
      title: "Buy duct adapter",
      priority: "P2",
      execution_type: "purchase",
      ball_in_court: "me",
      description: "Check 6-inch collar size",
    },
    { now: NOW, nextId: () => "task_1" },
  );
  if (!t1.ok) throw new Error(t1.error.message);
  graph = t1.value.graph;

  const t2 = createTask(
    graph,
    {
      title: "Mount hood unit",
      priority: "P0",
      execution_type: "diy",
      ball_in_court: "me",
    },
    { now: NOW, nextId: () => "task_2" },
  );
  if (!t2.ok) throw new Error(t2.error.message);
  graph = t2.value.graph;

  const t3 = createTask(
    graph,
    {
      title: "Test exhaust fan",
      priority: "P1",
      execution_type: "diy",
      ball_in_court: "me",
    },
    { now: NOW, nextId: () => "task_3" },
  );
  if (!t3.ok) throw new Error(t3.error.message);
  graph = t3.value.graph;

  const tDone = createTask(
    graph,
    { title: "Measure cabinet opening", execution_type: "diy" },
    { now: NOW, nextId: () => "task_done" },
  );
  if (!tDone.ok) throw new Error(tDone.error.message);
  graph = tDone.value.graph;

  let auxSeq = 0;
  const nextAuxId = () => `aux_${++auxSeq}`;

  const tDoneRes = transitionStatus(
    graph,
    "task_done",
    "done",
    { now: NOW, nextId: nextAuxId },
    TODAY,
  );
  if (!tDoneRes.ok) throw new Error(tDoneRes.error.message);
  graph = tDoneRes.value.graph;

  // Task with canceled prerequisites to test AC-3 review alerts
  const tPrereqA = createTask(
    graph,
    { title: "Old Permit Path A" },
    { now: NOW, nextId: () => "prereq_a" },
  );
  if (!tPrereqA.ok) throw new Error(tPrereqA.error.message);
  graph = tPrereqA.value.graph;

  const tPrereqB = createTask(
    graph,
    { title: "Old Permit Path B" },
    { now: NOW, nextId: () => "prereq_b" },
  );
  if (!tPrereqB.ok) throw new Error(tPrereqB.error.message);
  graph = tPrereqB.value.graph;

  const tReview = createTask(
    graph,
    { title: "Schedule final hood install" },
    { now: NOW, nextId: () => "task_review" },
  );
  if (!tReview.ok) throw new Error(tReview.error.message);
  graph = tReview.value.graph;

  const depA = addDependency(graph, "task_review", "prereq_a");
  if (!depA.ok) throw new Error(depA.error.message);
  graph = depA.value.graph;

  const depB = addDependency(graph, "task_review", "prereq_b");
  if (!depB.ok) throw new Error(depB.error.message);
  graph = depB.value.graph;

  const cancelA = transitionStatus(
    graph,
    "prereq_a",
    "canceled",
    { now: NOW, nextId: nextAuxId },
    TODAY,
  );
  if (!cancelA.ok) throw new Error(cancelA.error.message);
  graph = cancelA.value.graph;

  const cancelB = transitionStatus(
    graph,
    "prereq_b",
    "canceled",
    { now: NOW, nextId: nextAuxId },
    TODAY,
  );
  if (!cancelB.ok) throw new Error(cancelB.error.message);
  graph = cancelB.value.graph;

  // Dependency chain: task_1 -> task_2 -> task_3 (elevates task_1 to P0, blast radius total 2)
  const dep12 = addDependency(graph, "task_2", "task_1");
  if (!dep12.ok) throw new Error(dep12.error.message);
  graph = dep12.value.graph;

  const dep23 = addDependency(graph, "task_3", "task_2");
  if (!dep23.ok) throw new Error(dep23.error.message);
  graph = dep23.value.graph;

  // Fulfills & Advances & Spaces
  const ful1 = addFulfills(graph, "task_1", "deliv_1");
  if (!ful1.ok) throw new Error(ful1.error.message);
  graph = ful1.value.graph;

  const adv1 = addAdvances(graph, "task_1", "gate_child");
  if (!adv1.ok) throw new Error(adv1.error.message);
  graph = adv1.value.graph;

  const inSpaceDeliv = addInSpace(graph, "deliv_1", "space_1");
  if (!inSpaceDeliv.ok) throw new Error(inSpaceDeliv.error.message);
  graph = inSpaceDeliv.value.graph;

  const inSpaceTask = addInSpace(graph, "task_done", "space_1");
  if (!inSpaceTask.ok) throw new Error(inSpaceTask.error.message);
  graph = inSpaceTask.value.graph;

  // Bundle + Contacts
  const b1 = createBundle(
    graph,
    { title: "HVAC Vendors", kind: "vendor_quote", notes: "Compare warranties" },
    { now: NOW, nextId: () => "bundle_1" },
  );
  if (!b1.ok) throw new Error(b1.error.message);
  graph = b1.value.graph;

  const inBundleT1 = addInBundle(graph, "task_1", "bundle_1");
  if (!inBundleT1.ok) throw new Error(inBundleT1.error.message);
  graph = inBundleT1.value.graph;

  const c1 = createContact(
    graph,
    {
      name: "Alex Rivera",
      role_or_trade: "HVAC Tech",
      phone: "+15551234567",
      email: "alex@example.com",
      notes: "Prefers text",
    },
    { now: NOW, nextId: () => "contact_1" },
  );
  if (!c1.ok) throw new Error(c1.error.message);
  graph = c1.value.graph;

  const c2 = createContact(
    graph,
    {
      name: "Jordan Lee",
      role_or_trade: "Sheet Metal",
      phone: "+15557654321",
      email: "jordan@example.com",
    },
    { now: NOW, nextId: () => "contact_2" },
  );
  if (!c2.ok) throw new Error(c2.error.message);
  graph = c2.value.graph;

  // Link both contacts as candidates on bundle_1 so task_1 gets multiple_candidates fallback
  const hc1 = addHasContact(graph, "bundle_1", "contact_1", "candidate");
  if (!hc1.ok) throw new Error(hc1.error.message);
  graph = hc1.value.graph;

  const hc2 = addHasContact(graph, "bundle_1", "contact_2", "candidate");
  if (!hc2.ok) throw new Error(hc2.error.message);
  graph = hc2.value.graph;

  // Link contact_1 directly to an overdue waiting task for Contact operational grouping
  const tWaiting = createTask(
    graph,
    {
      title: "Wait for quote PDF",
      ball_in_court: "external",
      follow_up_date: "2026-04-08",
    },
    { now: NOW, nextId: () => "task_waiting" },
  );
  if (!tWaiting.ok) throw new Error(tWaiting.error.message);
  graph = tWaiting.value.graph;

  const hcWait = addHasContact(graph, "task_waiting", "contact_1", null);
  if (!hcWait.ok) throw new Error(hcWait.error.message);
  graph = hcWait.value.graph;

  const noteRes = addTimelineNote(graph, "task_waiting", "Sent specs by email", {
    now: "2026-04-09T12:00:00Z",
    nextId: () => "note_1",
  });
  if (!noteRes.ok) throw new Error(noteRes.error.message);
  graph = noteRes.value.graph;

  // Update task_1 with a direct note too
  const noteT1 = addTimelineNote(graph, "task_1", "Measured 6 inch duct", {
    now: "2026-04-10T11:00:00Z",
    nextId: () => "note_2",
  });
  if (!noteT1.ok) throw new Error(noteT1.error.message);
  graph = noteT1.value.graph;

  // Ensure task_waiting has updated_at
  const upd = updateTask(graph, "task_waiting", { description: "Follow up soon" }, { now: NOW });
  if (!upd.ok) throw new Error(upd.error.message);
  graph = upd.value.graph;

  return graph;
}

describe("EntityInspectionDrawer", () => {
  let restoreViewport: (() => void) | null = null;

  afterEach(() => {
    if (restoreViewport !== null) {
      restoreViewport();
      restoreViewport = null;
    }
  });

  function renderDrawer(
    overrides: Partial<CasaOpsAppContextValue> = {},
    extraSectionsSlot?: (entityId: string) => React.ReactNode,
  ) {
    const ctx = createMockAppContext({
      graph: buildRichGraph(),
      today: TODAY,
      ...overrides,
    });
    const rendered = render(
      <CasaOpsAppContext.Provider value={ctx}>
        <EntityInspectionDrawer extraSectionsSlot={extraSectionsSlot} />
      </CasaOpsAppContext.Provider>,
    );
    return { ctx, ...rendered };
  }

  it("renders nothing when drawerStack is empty", () => {
    const { container } = renderDrawer({ drawerStack: [] });
    expect(container.firstChild).toBeNull();
  });

  it("displays priority + clickable elevation source, blast radius, inherited contacts with Save to this task, linker, and extraSectionsSlot", async () => {
    restoreViewport = mockViewport("desktop");
    const user = userEvent.setup();
    const { ctx } = renderDrawer({ drawerStack: ["deliv_1", "task_1"] }, (id) => (
      <div data-testid="extra-slot">Extra for {id}</div>
    ));

    // Back button visible when stack > 1
    await user.click(screen.getByRole("button", { name: /back/i }));
    expect(ctx.popInspectEntity).toHaveBeenCalledTimes(1);

    // Desktop expand/collapse toggle
    const expandBtn = screen.getByRole("button", { name: /expand to full page/i });
    await user.click(expandBtn);
    expect(screen.getByRole("button", { name: /collapse to drawer/i })).toBeInTheDocument();

    // Priority + clickable elevation source
    expect(screen.getByText("P0 — Urgent")).toBeInTheDocument();
    const elevationBtn = screen.getByRole("button", {
      name: /raised to P0 because it blocks/i,
    });
    await user.click(elevationBtn);
    expect(ctx.pushInspectEntity).toHaveBeenCalled();

    // Blast radius breakdown matches derived state
    const br = ctx.derived.tasks.task_1?.blast_radius;
    if (!br) throw new Error("Expected task_1 blast_radius");
    const expectedImm = br.immediately_unblocks_ids.length;
    const expectedOthers = Math.max(0, br.total - expectedImm);
    expect(br.total).toBeGreaterThanOrEqual(2);
    expect(
      screen.getByText(
        new RegExp(`Unblocks ${expectedImm} right away · Helps move ${expectedOthers} others`, "i"),
      ),
    ).toBeInTheDocument();

    // Bundle-inherited candidate contacts with per-candidate "Save to this task"
    const saveButtons = screen.getAllByRole("button", { name: /save to this task/i });
    expect(saveButtons).toHaveLength(2);
    const firstSave = saveButtons[0];
    if (!firstSave) throw new Error("Expected Save to this task button");
    await user.click(firstSave);
    expect(ctx.linkContactToEntity).toHaveBeenCalledWith("task_1", "contact_1");

    // Link existing contact selector
    const select = screen.getByLabelText(/link existing contact/i);
    await user.selectOptions(select, "contact_2");
    await user.click(screen.getByRole("button", { name: /^link contact$/i }));
    expect(ctx.linkContactToEntity).toHaveBeenCalledWith("task_1", "contact_2");

    // Timeline note preview
    expect(screen.getByText("Measured 6 inch duct")).toBeInTheDocument();

    // Extra sections slot
    expect(screen.getByTestId("extra-slot")).toHaveTextContent("Extra for task_1");
  });

  it("supports inline title typo-fix with explicit Save/Cancel, disabled states, no blur-to-save race, and preserves draft across graph updates", async () => {
    const user = userEvent.setup();
    const ctx = createMockAppContext({
      graph: buildRichGraph(),
      today: TODAY,
      drawerStack: ["task_1"],
    });

    const { rerender } = render(
      <CasaOpsAppContext.Provider value={ctx}>
        <EntityInspectionDrawer />
      </CasaOpsAppContext.Provider>,
    );

    await user.click(screen.getByRole("button", { name: /edit title/i }));
    const input = screen.getByLabelText(/title/i);
    const saveBtn = screen.getByRole("button", { name: /^save$/i });
    const cancelBtn = screen.getByRole("button", { name: /^cancel$/i });

    // Unchanged title disables Save
    expect(saveBtn).toBeDisabled();

    // Empty title disables Save
    await user.clear(input);
    expect(saveBtn).toBeDisabled();

    // Typing new title enables Save; blurring does NOT auto-save
    await user.type(input, "Buy 6-inch duct adapter");
    expect(saveBtn).toBeEnabled();
    fireEvent.blur(input);
    expect(ctx.updateEntityTitle).not.toHaveBeenCalled();

    // External graph update preserves typed draft
    rerender(
      <CasaOpsAppContext.Provider value={{ ...ctx, graph: { ...ctx.graph } }}>
        <EntityInspectionDrawer />
      </CasaOpsAppContext.Provider>,
    );
    expect(screen.getByLabelText(/title/i)).toHaveValue("Buy 6-inch duct adapter");

    // Cancel exits edit mode without saving
    await user.click(cancelBtn);
    expect(ctx.updateEntityTitle).not.toHaveBeenCalled();

    // Enter saves edited title
    await user.click(screen.getByRole("button", { name: /edit title/i }));
    const input2 = screen.getByLabelText(/title/i);
    await user.clear(input2);
    await user.type(input2, "Buy stainless duct adapter{Enter}");
    await waitFor(() => {
      expect(ctx.updateEntityTitle).toHaveBeenCalledWith("task_1", "Buy stainless duct adapter");
    });
  });

  it("omits Pause (Defer) and Cancel on Gate entities and shows inline disabled reasons on blocked Gate", () => {
    renderDrawer({ drawerStack: ["gate_parent"] });

    // Overflow menu (Pause / Cancel) strictly omitted on Gate
    expect(screen.queryByRole("button", { name: /more actions/i })).not.toBeInTheDocument();
    expect(screen.queryByText(/pause \(defer\)/i)).not.toBeInTheDocument();

    // Gate parent has 1 locked sub-gate -> Unlock Gate disabled with inline reason
    const unlockBtn = screen.getByRole("button", { name: /unlock gate/i });
    expect(unlockBtn).toBeDisabled();
    expect(screen.getAllByText(/Blocked by 1 locked sub-gate/i).length).toBeGreaterThanOrEqual(1);
  });

  it("renders Pause (Defer) and Cancel in overflow menu on Task and Reopen on resolved Task", async () => {
    const user = userEvent.setup();
    const { ctx, unmount } = renderDrawer({ drawerStack: ["task_1"] });

    await user.click(screen.getByRole("button", { name: /more actions/i }));
    await user.click(screen.getByRole("menuitem", { name: /pause \(defer\)/i }));
    expect(ctx.requestDeferEntity).toHaveBeenCalledWith("task_1");

    await user.click(screen.getByRole("button", { name: /more actions/i }));
    await user.click(screen.getByRole("menuitem", { name: /^cancel$/i }));
    expect(ctx.requestCancelEntity).toHaveBeenCalledWith("task_1");
    unmount();

    // Resolved task shows Reopen
    const { ctx: doneCtx } = renderDrawer({ drawerStack: ["task_done"] });
    await user.click(screen.getByRole("button", { name: /reopen/i }));
    expect(doneCtx.reopenEntity).toHaveBeenCalledWith("task_done");
  });

  it("renders Prerequisite Canceled Alert with individual Dismiss and Dismiss all (K) buttons (AC-3)", async () => {
    const user = userEvent.setup();
    const scrollIntoView = vi.fn();
    Element.prototype.scrollIntoView = scrollIntoView;

    const { ctx } = renderDrawer({
      drawerStack: ["task_review"],
      drawerScrollTarget: "cancellation-review",
    });

    const alertSection = screen.getByRole("region", { name: /prerequisite canceled/i });
    expect(within(alertSection).getByText("Old Permit Path A")).toBeInTheDocument();
    expect(within(alertSection).getByText("Old Permit Path B")).toBeInTheDocument();

    const dismissButtons = within(alertSection).getAllByRole("button", { name: /^dismiss$/i });
    expect(dismissButtons).toHaveLength(2);

    const firstDismiss = dismissButtons[0];
    if (!firstDismiss) throw new Error("Expected individual Dismiss button");
    await user.click(firstDismiss);
    expect(ctx.dismissCancellationReviewItem).toHaveBeenCalledTimes(1);

    await user.click(within(alertSection).getByRole("button", { name: /dismiss all \(2\)/i }));
    expect(ctx.dismissAllCancellationReviews).toHaveBeenCalledWith("task_review");

    expect(ctx.clearDrawerScrollTarget).toHaveBeenCalledTimes(1);
  });

  it("renders Space entity with Deliverables, Standalone Tasks, Sub-spaces, and Filter Focus to <Space>", async () => {
    restoreViewport = mockViewport("mobile");
    const user = userEvent.setup();
    const { ctx } = renderDrawer({ drawerStack: ["space_1"] });

    expect(screen.getByText("New Range Hood")).toBeInTheDocument();
    expect(screen.getByText("Measure cabinet opening")).toBeInTheDocument();
    expect(screen.getByText("Pantry")).toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: /filter focus to kitchen/i }));
    expect(ctx.filterFocusToSpace).toHaveBeenCalledWith("space_1");
    expect(ctx.closeInspectEntity).toHaveBeenCalledTimes(1);
  });

  it("renders Bundle vendor groups and Contact operational grouping + aggregated timeline", async () => {
    const user = userEvent.setup();
    const { unmount } = renderDrawer({ drawerStack: ["bundle_1"] });

    expect(screen.getByText("HVAC Vendors")).toBeInTheDocument();
    expect(screen.getByText("Compare warranties")).toBeInTheDocument();
    expect(screen.getByText("Candidate")).toBeInTheDocument();
    expect(screen.getByText("Alex Rivera")).toBeInTheDocument();
    unmount();

    const { ctx } = renderDrawer({ drawerStack: ["contact_1"] });
    expect(screen.getByText("Alex Rivera")).toBeInTheDocument();
    expect(screen.getByText("HVAC Tech")).toBeInTheDocument();
    expect(screen.getByRole("heading", { name: "Overdue" })).toBeInTheDocument();
    expect(screen.getByText("Wait for quote PDF")).toBeInTheDocument();
    // Aggregated timeline entry from linked task_waiting
    expect(screen.getByText("Sent specs by email")).toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: /wait for quote pdf/i }));
    expect(ctx.pushInspectEntity).toHaveBeenCalledWith("task_waiting");
  });

  it("renders View in Graph button when onViewInGraph callback is provided", async () => {
    const user = userEvent.setup();
    const onViewInGraph = vi.fn();
    renderDrawer({ drawerStack: ["deliv_1"], onViewInGraph });

    await user.click(screen.getByRole("button", { name: /view in graph/i }));
    expect(onViewInGraph).toHaveBeenCalledWith("deliv_1");
  });

  it("supports inline Check-In Date quick-edit (+2d, +1w, date input, Clear) and direct contact Unlink", async () => {
    const user = userEvent.setup();
    const { ctx } = renderDrawer({ drawerStack: ["task_waiting"] });

    // Direct contact Unlink
    await user.click(screen.getByRole("button", { name: /^unlink$/i }));
    expect(ctx.unlinkContactFromEntity).toHaveBeenCalledWith("task_waiting", "contact_1");

    // Check-In Date editor
    await user.click(screen.getByRole("button", { name: /edit check-in date/i }));
    await user.click(screen.getByRole("button", { name: "+2d" }));
    expect(ctx.updateCheckInDates).toHaveBeenCalledWith(
      [{ id: "task_waiting", entityType: "task" }],
      "2026-04-12",
    );

    await user.click(screen.getByRole("button", { name: /edit check-in date/i }));
    await user.click(screen.getByRole("button", { name: "+1w" }));
    expect(ctx.updateCheckInDates).toHaveBeenCalledWith(
      [{ id: "task_waiting", entityType: "task" }],
      "2026-04-17",
    );

    await user.click(screen.getByRole("button", { name: /edit check-in date/i }));
    fireEvent.change(screen.getByLabelText(/^check-in date$/i), {
      target: { value: "2026-04-25" },
    });
    await waitFor(() => {
      expect(ctx.updateCheckInDates).toHaveBeenCalledWith(
        [{ id: "task_waiting", entityType: "task" }],
        "2026-04-25",
      );
    });

    await user.click(screen.getByRole("button", { name: /edit check-in date/i }));
    await user.click(screen.getByRole("button", { name: /^clear$/i }));
    expect(ctx.updateCheckInDates).toHaveBeenCalledWith(
      [{ id: "task_waiting", entityType: "task" }],
      null,
    );
  });

  it("renders Needs Next Action (no_delivery_step_yet & stalled_on_deferred_work), Paused banners, and Resume actions", async () => {
    const user = userEvent.setup();
    let graph = createEmptyGraph();
    let seq = 0;
    const nextId = () => `n_${++seq}`;

    // Deliverable with 0 delivery steps (only prep done) -> no_delivery_step_yet
    const dPrep = createDeliverable(
      graph,
      { title: "Garage Shelving" },
      { now: NOW, nextId: () => "d_prep" },
    );
    if (!dPrep.ok) throw new Error(dPrep.error.message);
    graph = dPrep.value.graph;

    const tPrep = createTask(
      graph,
      { title: "Measure wall studs", execution_type: "discovery" },
      { now: NOW, nextId: () => "t_prep" },
    );
    if (!tPrep.ok) throw new Error(tPrep.error.message);
    graph = tPrep.value.graph;

    const fPrep = addFulfills(graph, "t_prep", "d_prep");
    if (!fPrep.ok) throw new Error(fPrep.error.message);
    graph = fPrep.value.graph;

    const donePrep = transitionStatus(graph, "t_prep", "done", { now: NOW, nextId }, TODAY);
    if (!donePrep.ok) throw new Error(donePrep.error.message);
    graph = donePrep.value.graph;

    // Deliverable stalled on deferred task, plus a dependent blocked by deferred task
    const dStalled = createDeliverable(
      graph,
      { title: "Backyard Patio" },
      { now: NOW, nextId: () => "d_stalled" },
    );
    if (!dStalled.ok) throw new Error(dStalled.error.message);
    graph = dStalled.value.graph;

    const tDeferred = createTask(
      graph,
      { title: "Pour concrete pad", execution_type: "vendor" },
      { now: NOW, nextId: () => "t_deferred" },
    );
    if (!tDeferred.ok) throw new Error(tDeferred.error.message);
    graph = tDeferred.value.graph;

    const tChildEff = createTask(
      graph,
      { title: "Verify rebar spacing", parent_id: "t_deferred", execution_type: "diy" },
      { now: NOW, nextId: () => "t_child_eff" },
    );
    if (!tChildEff.ok) throw new Error(tChildEff.error.message);
    graph = tChildEff.value.graph;

    const tBlockedByDef = createTask(
      graph,
      { title: "Place patio furniture", execution_type: "diy" },
      { now: NOW, nextId: () => "t_blocked_def" },
    );
    if (!tBlockedByDef.ok) throw new Error(tBlockedByDef.error.message);
    graph = tBlockedByDef.value.graph;

    const fStalled = addFulfills(graph, "t_deferred", "d_stalled");
    if (!fStalled.ok) throw new Error(fStalled.error.message);
    graph = fStalled.value.graph;

    const depDef = addDependency(graph, "t_blocked_def", "t_deferred");
    if (!depDef.ok) throw new Error(depDef.error.message);
    graph = depDef.value.graph;

    const defRes = transitionStatus(graph, "t_deferred", "deferred", { now: NOW, nextId }, TODAY);
    if (!defRes.ok) throw new Error(defRes.error.message);
    graph = defRes.value.graph;

    // 1. no_delivery_step_yet banner
    const { ctx: ctx1, unmount: unmount1 } = renderDrawer({ graph, drawerStack: ["d_prep"] });
    expect(screen.getByText(/0 delivery steps · 1 prep done/i)).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: /\+ add next step/i }));
    expect(ctx1.openCapture).toHaveBeenCalledWith({
      initialEntityType: "task",
      fulfillsDeliverableId: "d_prep",
    });
    unmount1();

    // 2. stalled_on_deferred_work banner
    const { ctx: ctx2, unmount: unmount2 } = renderDrawer({ graph, drawerStack: ["d_stalled"] });
    expect(screen.getByText(/stalled because remaining steps are paused/i)).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: /resume deferred step/i }));
    expect(ctx2.resumeDeferredTargets).toHaveBeenCalledWith(["t_deferred"]);
    unmount2();

    // 3. Directly deferred banner with active conflict count
    const { ctx: ctx3, unmount: unmount3 } = renderDrawer({ graph, drawerStack: ["t_deferred"] });
    expect(screen.getByText(/Paused \(Deferred\) — blocking 1 active item/i)).toBeInTheDocument();
    const resumeButtons = screen.getAllByRole("button", { name: /^resume$/i });
    const firstResume = resumeButtons[0];
    if (!firstResume) throw new Error("Expected Resume button");
    await user.click(firstResume);
    expect(ctx3.resumeDeferredTargets).toHaveBeenCalledWith(["t_deferred"]);
    unmount3();

    // 4. Effectively deferred banner ("Paused via <Cause>")
    const { ctx: ctx4 } = renderDrawer({ graph, drawerStack: ["t_child_eff"] });
    expect(
      screen.getByRole("heading", { name: /Paused via Pour concrete pad/i }),
    ).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: /resume causing item/i }));
    expect(ctx4.resumeDeferredTargets).toHaveBeenCalledWith(["t_deferred"]);
  });

  it("handles deleted entity gracefully and scrolls to blocks-unlocks & contacts targets", async () => {
    const scrollIntoView = vi.fn();
    Element.prototype.scrollIntoView = scrollIntoView;

    const { ctx: missingCtx, unmount: unmountMissing } = renderDrawer({
      drawerStack: ["space_1", "does_not_exist"],
    });
    expect(screen.getByText(/this item no longer exists/i)).toBeInTheDocument();
    fireEvent.keyDown(window, { key: "Escape" });
    expect(missingCtx.closeInspectEntity).toHaveBeenCalledTimes(1);
    unmountMissing();

    const { ctx: scrollCtx } = renderDrawer({
      drawerStack: ["task_1"],
      drawerScrollTarget: "blocks-unlocks",
    });
    expect(scrollIntoView).toHaveBeenCalled();
    expect(scrollCtx.clearDrawerScrollTarget).toHaveBeenCalledTimes(1);
  });

  it("yields Escape to higher-layer modals (pendingDialog, captureContext, quickSearchOpen, importModalOpen)", () => {
    const cases: Partial<CasaOpsAppContextValue>[] = [
      { pendingDialog: { kind: "discard_unsaved" } },
      { captureContext: { initialEntityType: "task" } },
      { quickSearchOpen: true },
      { importModalOpen: true },
    ];

    for (const modalState of cases) {
      const { ctx, unmount } = renderDrawer({
        drawerStack: ["task_1"],
        ...modalState,
      });
      fireEvent.keyDown(window, { key: "Escape" });
      expect(ctx.closeInspectEntity).not.toHaveBeenCalled();
      unmount();
    }
  });

  it("does not double-count paused subtasks/steps as open in inline disabled reasons", () => {
    let graph = createEmptyGraph();
    let seq = 0;
    const nextId = () => `dc_${++seq}`;

    const d = createDeliverable(
      graph,
      { title: "Deck Staining" },
      { now: NOW, nextId: () => "d_dc" },
    );
    if (!d.ok) throw new Error(d.error.message);
    graph = d.value.graph;

    const t = createTask(
      graph,
      { title: "Sand deck boards", execution_type: "diy" },
      { now: NOW, nextId: () => "t_dc" },
    );
    if (!t.ok) throw new Error(t.error.message);
    graph = t.value.graph;

    const f = addFulfills(graph, "t_dc", "d_dc");
    if (!f.ok) throw new Error(f.error.message);
    graph = f.value.graph;

    const def = transitionStatus(graph, "t_dc", "deferred", { now: NOW, nextId }, TODAY);
    if (!def.ok) throw new Error(def.error.message);
    graph = def.value.graph;

    renderDrawer({ graph, drawerStack: ["d_dc"] });
    expect(screen.getByText(/1 paused delivery step/i)).toBeInTheDocument();
    expect(screen.queryByText(/open delivery step/i)).not.toBeInTheDocument();
  });

  it("omits 'Still blocked' badge in Blocks / Unlocks when inspected node or downstream node is resolved", () => {
    let graph = createEmptyGraph();
    let seq = 0;
    const nextId = () => `res_${++seq}`;

    const tPre = createTask(
      graph,
      { title: "Completed prerequisite" },
      { now: NOW, nextId: () => "t_pre" },
    );
    if (!tPre.ok) throw new Error(tPre.error.message);
    graph = tPre.value.graph;

    const tDown = createTask(
      graph,
      { title: "Downstream task" },
      { now: NOW, nextId: () => "t_down" },
    );
    if (!tDown.ok) throw new Error(tDown.error.message);
    graph = tDown.value.graph;

    const dep = addDependency(graph, "t_down", "t_pre");
    if (!dep.ok) throw new Error(dep.error.message);
    graph = dep.value.graph;

    const donePre = transitionStatus(graph, "t_pre", "done", { now: NOW, nextId }, TODAY);
    if (!donePre.ok) throw new Error(donePre.error.message);
    graph = donePre.value.graph;

    renderDrawer({ graph, drawerStack: ["t_pre"] });
    expect(screen.getByText("Downstream task")).toBeInTheDocument();
    expect(screen.queryByText("Still blocked")).not.toBeInTheDocument();
    expect(screen.queryByText("Unblocks right away")).not.toBeInTheDocument();
  });
});

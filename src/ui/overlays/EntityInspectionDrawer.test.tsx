import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  addAdvances,
  addDependency,
  addFulfills,
  addHasContact,
  addInBundle,
  addInSpace,
  addReferenceSpec,
  addTargets,
  addTimelineNote,
  completeRecurringOccurrence,
  createBundle,
  createContact,
  createDeliverable,
  createEmptyGraph,
  createFixture,
  createGate,
  createSpace,
  createTask,
  deleteEntity,
  flipBallInCourt,
  skipRecurringOccurrence,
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

  it("omits Pause (Defer) and Cancel on Gate entities, exposes Delete Gate in overflow, and shows inline disabled reasons on blocked Gate", async () => {
    const user = userEvent.setup();
    const { ctx } = renderDrawer({ drawerStack: ["gate_parent"] });

    // Overflow menu is available for all 6 entity types (AC-1), exposing Delete Gate while omitting Pause / Cancel
    await user.click(screen.getByRole("button", { name: /more actions/i }));
    expect(screen.queryByRole("menuitem", { name: /pause \(defer\)/i })).not.toBeInTheDocument();
    expect(screen.queryByRole("menuitem", { name: /^cancel$/i })).not.toBeInTheDocument();
    await user.click(screen.getByRole("menuitem", { name: /delete gate/i }));
    expect(ctx.openDeleteEntityModal).toHaveBeenCalledWith("gate_parent");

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
    expect(screen.getByRole("heading", { name: /candidates/i })).toBeInTheDocument();
    expect(screen.getByText("Alex Rivera")).toBeInTheDocument();
    unmount();

    const { ctx } = renderDrawer({ drawerStack: ["contact_1"] });
    expect(screen.getByText("Alex Rivera")).toBeInTheDocument();
    expect(screen.getByText("HVAC Tech")).toBeInTheDocument();
    expect(screen.getByRole("heading", { name: /overdue \(1\)/i })).toBeInTheDocument();
    const quoteButtons = screen.getAllByRole("button", { name: /wait for quote pdf/i });
    expect(quoteButtons.length).toBeGreaterThanOrEqual(2);
    // Aggregated timeline entry from linked task_waiting
    expect(screen.getByText("Sent specs by email")).toBeInTheDocument();

    const firstQuoteBtn = quoteButtons[0];
    if (!firstQuoteBtn) throw new Error("Expected Wait for quote PDF button");
    await user.click(firstQuoteBtn);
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
      sourceView: "deliverable_detail",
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

  it("labels Back button as '← Back to <Previous Entity>', yields Escape to new #11 modals, and exposes Delete <EntityType> in overflow for all 6 types (AC-1)", async () => {
    const user = userEvent.setup();

    // 1. Back button shows previous entity title
    const { unmount: unmountBack } = renderDrawer({ drawerStack: ["deliv_1", "task_1"] });
    expect(screen.getByRole("button", { name: /back to new range hood/i })).toBeInTheDocument();
    unmountBack();

    // 2. Escape yields to new #11 higher modals (bulkWireModal, deleteEntityModalId, createModal, specsPreviewTarget)
    const higherModals: Partial<CasaOpsAppContextValue>[] = [
      { bulkWireModal: { gateId: "gate_child" } },
      { deleteEntityModalId: "task_1" },
      { createModal: { kind: "bundle" } },
      { specsPreviewTarget: { entityType: "task", entityId: "task_1" } },
    ];
    for (const modalState of higherModals) {
      const { ctx, unmount } = renderDrawer({ drawerStack: ["task_1"], ...modalState });
      fireEvent.keyDown(window, { key: "Escape" });
      expect(ctx.closeInspectEntity).not.toHaveBeenCalled();
      unmount();
    }

    // 3. Universal overflow menu with Delete <EntityType> across all 6 entity types
    const entities: readonly { readonly id: string; readonly deleteLabel: RegExp }[] = [
      { id: "space_1", deleteLabel: /delete space/i },
      { id: "gate_child", deleteLabel: /delete gate/i },
      { id: "deliv_1", deleteLabel: /delete deliverable/i },
      { id: "task_done", deleteLabel: /delete task/i },
      { id: "bundle_1", deleteLabel: /delete bundle/i },
      { id: "contact_1", deleteLabel: /delete contact/i },
    ];
    for (const { id, deleteLabel } of entities) {
      const { ctx, unmount } = renderDrawer({ drawerStack: [id] });
      await user.click(screen.getByRole("button", { name: /more actions/i }));
      await user.click(screen.getByRole("menuitem", { name: deleteLabel }));
      expect(ctx.openDeleteEntityModal).toHaveBeenCalledWith(id);
      unmount();
    }
  });

  it("embeds ReferenceSpecsCard on Space Detail with dirty close guard and surfaces Specs (N) chip on Task & Deliverable Detail (AC-2, AC-9)", async () => {
    const user = userEvent.setup();
    let graph = buildRichGraph();
    const specRes = addReferenceSpec(
      graph,
      {
        entity_id: "space_1",
        kind: "note",
        label: "Cabinet opening",
        value: "76cm x 90cm",
      },
      { now: NOW, nextId: () => "spec_1" },
    );
    if (!specRes.ok) throw new Error(specRes.error.message);
    graph = specRes.value.graph;

    // 1. Space Detail embeds ReferenceSpecsCard and confirms closing when ReferenceSpecsCard is dirty
    const { ctx: spaceCtx, unmount: unmountSpace } = renderDrawer({
      graph,
      drawerStack: ["space_1"],
    });
    expect(screen.getByText("Cabinet opening")).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: /\+ add spec/i }));
    await user.type(screen.getByLabelText(/^label$/i), "Paint code");

    // Clicking Close prompts "Discard unsaved changes?" instead of immediately closing
    await user.click(screen.getByRole("button", { name: /close drawer/i }));
    expect(spaceCtx.closeInspectEntity).not.toHaveBeenCalled();
    expect(screen.getByText(/discard unsaved changes\?/i)).toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: /keep editing/i }));
    expect(screen.queryByText(/discard unsaved changes\?/i)).not.toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: /close drawer/i }));
    await user.click(screen.getByRole("button", { name: /^discard$/i }));
    expect(spaceCtx.closeInspectEntity).toHaveBeenCalledTimes(1);
    unmountSpace();

    // 2. Deliverable Detail surfaces Specs (1) chip opening openSpecsPreview
    const { ctx: delivCtx, unmount: unmountDeliv } = renderDrawer({
      graph,
      drawerStack: ["deliv_1"],
    });
    await user.click(screen.getByRole("button", { name: /specs \(1\)/i }));
    expect(delivCtx.openSpecsPreview).toHaveBeenCalledWith({
      entityType: "deliverable",
      entityId: "deliv_1",
    });
    unmountDeliv();

    // 3. Task Detail inherits space specs from deliv_1 -> surfaces Specs (1) chip
    const { ctx: taskCtx } = renderDrawer({
      graph,
      drawerStack: ["task_1"],
    });
    await user.click(screen.getByRole("button", { name: /specs \(1\)/i }));
    expect(taskCtx.openSpecsPreview).toHaveBeenCalledWith({
      entityType: "task",
      entityId: "task_1",
    });
  });

  it("renders delegated Gate guidance note, Actions Pushing This Gate scroll target, and Link to Bundle button (AC-3)", async () => {
    const user = userEvent.setup();
    const scrollIntoView = vi.fn();
    Element.prototype.scrollIntoView = scrollIntoView;

    const { ctx } = renderDrawer({
      drawerStack: ["gate_child"],
      drawerScrollTarget: "advances-actions",
    });

    // gate_child is delegated to task_1 -> shows exact delegated guidance note
    expect(
      screen.getByText(
        /tracked by action\(s\) below — update follow-ups there unless setting a gate reminder\./i,
      ),
    ).toBeInTheDocument();

    expect(scrollIntoView).toHaveBeenCalled();
    expect(ctx.clearDrawerScrollTarget).toHaveBeenCalledTimes(1);

    // Link to Bundle opens bulkWireModal({ gateId })
    await user.click(screen.getByRole("button", { name: /link to bundle/i }));
    expect(ctx.openBulkWireModal).toHaveBeenCalledWith({ gateId: "gate_child" });
  });

  it("supports immediate structured controls, free-text Save/Cancel with multi-tab stale-draft warning, remote-delete copyable recovery, and dirty Back/Close guard (AC-9)", async () => {
    const user = userEvent.setup();
    const initialGraph = buildRichGraph();
    const ctx = createMockAppContext({
      graph: initialGraph,
      today: TODAY,
      drawerStack: ["deliv_1", "task_1"],
    });

    const { rerender } = render(
      <CasaOpsAppContext.Provider value={ctx}>
        <EntityInspectionDrawer />
      </CasaOpsAppContext.Provider>,
    );

    // Structured controls commit immediately
    await user.selectOptions(screen.getByLabelText(/^priority$/i), "P1");
    expect(ctx.updateTaskFields).toHaveBeenCalledWith("task_1", { priority: "P1" });

    await user.selectOptions(screen.getByLabelText(/execution type/i), "");
    expect(ctx.updateTaskFields).toHaveBeenCalledWith("task_1", { execution_type: null });

    const turnGroup = screen.getByRole("group", { name: /^turn$/i });
    await user.click(within(turnGroup).getByRole("button", { name: /waiting on external/i }));
    expect(ctx.setEntityBallInCourt).toHaveBeenCalledWith("task_1", "external");

    // Free-text Description editor: open, type draft, blur does NOT save
    await user.click(screen.getByRole("button", { name: /edit description/i }));
    const descBox = screen.getByLabelText(/^description$/i);
    await user.clear(descBox);
    await user.type(descBox, "Local typed description");
    fireEvent.blur(descBox);
    expect(ctx.updateTaskFields).not.toHaveBeenCalledWith("task_1", {
      description: "Local typed description",
    });

    // Unrelated update preserves draft silently with zero warning banner
    const unrelatedGraphRes = updateTask(
      initialGraph,
      "task_2",
      { description: "Other task changed" },
      { now: "2026-04-10T10:05:00Z" },
    );
    if (!unrelatedGraphRes.ok) throw new Error(unrelatedGraphRes.error.message);
    rerender(
      <CasaOpsAppContext.Provider value={{ ...ctx, graph: unrelatedGraphRes.value.graph }}>
        <EntityInspectionDrawer />
      </CasaOpsAppContext.Provider>,
    );
    expect(screen.getByLabelText(/^description$/i)).toHaveValue("Local typed description");
    expect(screen.queryByText(/updated in another tab/i)).not.toBeInTheDocument();

    // Remote field change on task_1 description shows stale-draft warning and preserves draft
    const conflictGraphRes = updateTask(
      initialGraph,
      "task_1",
      { description: "Remote tab description" },
      { now: "2026-04-10T10:10:00Z" },
    );
    if (!conflictGraphRes.ok) throw new Error(conflictGraphRes.error.message);
    rerender(
      <CasaOpsAppContext.Provider value={{ ...ctx, graph: conflictGraphRes.value.graph }}>
        <EntityInspectionDrawer />
      </CasaOpsAppContext.Provider>,
    );
    expect(
      screen.getByText(
        /updated in another tab — save replaces the newer text, or discard & load latest\./i,
      ),
    ).toBeInTheDocument();
    expect(screen.getByLabelText(/^description$/i)).toHaveValue("Local typed description");

    // Clicking Back while dirty prompts confirmation
    await user.click(screen.getByRole("button", { name: /back to new range hood/i }));
    expect(ctx.popInspectEntity).not.toHaveBeenCalled();
    expect(screen.getByText(/discard unsaved changes\?/i)).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: /keep editing/i }));

    // Remote deletion while editing keeps draft in read-only copyable recovery banner and disables Save
    const delRes = deleteEntity(initialGraph, "task_1", { now: NOW });
    if (!delRes.ok) throw new Error(delRes.error.message);
    rerender(
      <CasaOpsAppContext.Provider value={{ ...ctx, graph: delRes.value.graph }}>
        <EntityInspectionDrawer />
      </CasaOpsAppContext.Provider>,
    );
    expect(
      screen.getByText(/this item was deleted in another tab — copy your text before closing/i),
    ).toBeInTheDocument();
    expect(screen.getByDisplayValue("Local typed description")).toHaveAttribute("readonly");
    expect(screen.getByRole("button", { name: /^save$/i })).toBeDisabled();

    // Pressing Escape on remotely deleted recovery banner must NOT wipe the recovered text
    fireEvent.keyDown(window, { key: "Escape" });
    expect(screen.getByDisplayValue("Local typed description")).toBeInTheDocument();
    expect(ctx.closeInspectEntity).not.toHaveBeenCalled();
  });

  it("replaces + Add Subtask with Expand into Follow-up Work, calm cue, and DiscoveryFulfillsRepairBanner on eligible discovery tasks (AC-6, AC-10)", async () => {
    const user = userEvent.setup();
    let graph = buildRichGraph();
    const discRes = createTask(
      graph,
      { title: "Research induction models", execution_type: "discovery" },
      { now: NOW, nextId: () => "task_disc" },
    );
    if (!discRes.ok) throw new Error(discRes.error.message);
    graph = discRes.value.graph;

    // Attach legacy FULFILLS edge so DiscoveryFulfillsRepairBanner renders
    const fulRes = addFulfills(graph, "task_disc", "deliv_1");
    if (!fulRes.ok) throw new Error(fulRes.error.message);
    graph = fulRes.value.graph;

    // 1. With onExpandDiscovery provided
    const onExpandDiscovery = vi.fn();
    const { unmount } = renderDrawer({
      graph,
      drawerStack: ["task_disc"],
      onExpandDiscovery,
    });

    expect(screen.queryByRole("button", { name: /\+ add subtask/i })).not.toBeInTheDocument();
    expect(screen.getByText(/create follow-up steps via/i)).toBeInTheDocument();
    expect(
      screen.getByRole("button", { name: /switch to prerequisite link/i }),
    ).toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: /expand into follow-up work/i }));
    expect(onExpandDiscovery).toHaveBeenCalledWith("task_disc");
    unmount();

    // 2. Without onExpandDiscovery -> calls openDiscoveryExpansion(entityId)
    const { ctx: defaultCtx, unmount: unmountDefault } = renderDrawer({
      graph,
      drawerStack: ["task_disc"],
      onExpandDiscovery: undefined,
    });
    await user.click(screen.getByRole("button", { name: /expand into follow-up work/i }));
    expect(defaultCtx.openDiscoveryExpansion).toHaveBeenCalledWith("task_disc");
    unmountDefault();

    // 3. Canceled discovery task hides Expand into Follow-up Work
    const cancelRes = transitionStatus(
      graph,
      "task_disc",
      "canceled",
      { now: NOW, nextId: () => "cancel_disc_1" },
      TODAY,
    );
    if (!cancelRes.ok) throw new Error(cancelRes.error.message);
    renderDrawer({
      graph: cancelRes.value.graph,
      drawerStack: ["task_disc"],
      onExpandDiscovery: undefined,
    });
    expect(
      screen.queryByRole("button", { name: /expand into follow-up work/i }),
    ).not.toBeInTheDocument();
  });

  it("renders Bundle Detail vendor role groups, rejected-vendor open outreach warning, inline role change, + Create New Contact, Link Gate, and Gate-free + Add Items (AC-6)", async () => {
    const user = userEvent.setup();
    let graph = buildRichGraph();

    // Add a 3rd contact as Rejected and a 4th contact with null role
    const cRej = createContact(
      graph,
      { name: "Sam Patel", role_or_trade: "HVAC" },
      { now: NOW, nextId: () => "contact_rej" },
    );
    if (!cRej.ok) throw new Error(cRej.error.message);
    graph = cRej.value.graph;

    const cUntagged = createContact(
      graph,
      { name: "Morgan Chen", role_or_trade: "Electrician" },
      { now: NOW, nextId: () => "contact_null" },
    );
    if (!cUntagged.ok) throw new Error(cUntagged.error.message);
    graph = cUntagged.value.graph;

    const hcRej = addHasContact(graph, "bundle_1", "contact_rej", "rejected");
    if (!hcRej.ok) throw new Error(hcRej.error.message);
    graph = hcRej.value.graph;

    const hcNull = addHasContact(graph, "bundle_1", "contact_null", null);
    if (!hcNull.ok) throw new Error(hcNull.error.message);
    graph = hcNull.value.graph;

    // Open outreach task linked to rejected vendor in bundle_1
    const tOut = createTask(
      graph,
      {
        title: "Follow up on Sam's revised bid",
        execution_type: "outreach",
        ball_in_court: "external",
        follow_up_date: "2026-04-08",
      },
      { now: NOW, nextId: () => "task_out_rej" },
    );
    if (!tOut.ok) throw new Error(tOut.error.message);
    graph = tOut.value.graph;

    const inB = addInBundle(graph, "task_out_rej", "bundle_1");
    if (!inB.ok) throw new Error(inB.error.message);
    graph = inB.value.graph;

    const hcOut = addHasContact(graph, "task_out_rej", "contact_rej", null);
    if (!hcOut.ok) throw new Error(hcOut.error.message);
    graph = hcOut.value.graph;

    // Deferred overdue task on untagged vendor should NOT show Waiting · Overdue cue
    let seq = 0;
    const tDef = createTask(
      graph,
      {
        title: "Deferred electrical quote",
        execution_type: "outreach",
        ball_in_court: "external",
        follow_up_date: "2026-04-05",
      },
      { now: NOW, nextId: () => "task_def_vendor" },
    );
    if (!tDef.ok) throw new Error(tDef.error.message);
    graph = tDef.value.graph;

    const inBDef = addInBundle(graph, "task_def_vendor", "bundle_1");
    if (!inBDef.ok) throw new Error(inBDef.error.message);
    graph = inBDef.value.graph;

    const hcDef = addHasContact(graph, "task_def_vendor", "contact_null", null);
    if (!hcDef.ok) throw new Error(hcDef.error.message);
    graph = hcDef.value.graph;

    const defRes = transitionStatus(
      graph,
      "task_def_vendor",
      "deferred",
      { now: NOW, nextId: () => `def_${++seq}` },
      TODAY,
    );
    if (!defRes.ok) throw new Error(defRes.error.message);
    graph = defRes.value.graph;

    const { ctx } = renderDrawer({ graph, drawerStack: ["bundle_1"] });

    // Role not set badge + disabled placeholder option under Candidates
    expect(screen.getAllByText(/role not set/i).length).toBeGreaterThanOrEqual(1);
    expect(screen.getByText(/1 paused task/i)).toBeInTheDocument();

    // Selecting Candidate on untagged vendor (edge.role === null) triggers updateBundleVendorRole
    const untaggedSelect = screen.getByLabelText(/role for morgan chen/i);
    expect(untaggedSelect).toHaveValue("");
    await user.selectOptions(untaggedSelect, "candidate");
    expect(ctx.updateBundleVendorRole).toHaveBeenCalledWith(
      "bundle_1",
      "contact_null",
      "candidate",
    );

    // Rejected vendor warning for open outreach task
    expect(screen.getByText(/1 open outreach task still linked/i)).toBeInTheDocument();

    // Inline role change calls updateBundleVendorRole
    const roleSelect = screen.getByLabelText(/role for alex rivera/i);
    await user.selectOptions(roleSelect, "selected");
    expect(ctx.updateBundleVendorRole).toHaveBeenCalledWith("bundle_1", "contact_1", "selected");

    // + Create New Contact opens createModal with autoLinkRole: "candidate"
    await user.click(screen.getByRole("button", { name: /\+ create new contact/i }));
    expect(ctx.openCreateModal).toHaveBeenCalledWith({
      kind: "contact",
      autoLinkEntityId: "bundle_1",
      autoLinkRole: "candidate",
    });

    // Link Gate opens bulkWireModal({ bundleId })
    await user.click(screen.getByRole("button", { name: /link gate/i }));
    expect(ctx.openBulkWireModal).toHaveBeenCalledWith({ bundleId: "bundle_1" });

    // + Add Items excludes Gates
    await user.click(screen.getByRole("button", { name: /\+ add items/i }));
    expect(
      screen.queryByRole("button", { name: /electrical inspection/i }),
    ).not.toBeInTheDocument();
  });

  it("renders Contact Detail complete operational partition with via <Bundle> Pin to contact, Blocked & Paused, expandable Bundles, Activity (N) jump, and timeline toggle (AC-8)", async () => {
    const user = userEvent.setup();
    const scrollIntoView = vi.fn();
    Element.prototype.scrollIntoView = scrollIntoView;

    let graph = buildRichGraph();
    let seq = 0;
    const nextId = () => `ct_${++seq}`;

    // Make contact_1 the ONLY selected vendor on a second bundle so its tasks resolve via <Bundle>
    const bSel = createBundle(
      graph,
      { title: "Ductwork Window", kind: "work_window" },
      { now: NOW, nextId: () => "bundle_sel" },
    );
    if (!bSel.ok) throw new Error(bSel.error.message);
    graph = bSel.value.graph;

    const hcSel = addHasContact(graph, "bundle_sel", "contact_1", "selected");
    if (!hcSel.ok) throw new Error(hcSel.error.message);
    graph = hcSel.value.graph;

    // Unblocked my-turn task inherited via bundle_sel
    const tVia = createTask(
      graph,
      { title: "Confirm duct gauge", ball_in_court: "me" },
      { now: NOW, nextId: () => "task_via" },
    );
    if (!tVia.ok) throw new Error(tVia.error.message);
    graph = tVia.value.graph;

    const inBVia = addInBundle(graph, "task_via", "bundle_sel");
    if (!inBVia.ok) throw new Error(inBVia.error.message);
    graph = inBVia.value.graph;

    // Blocked task directly linked to contact_1 -> must appear in collapsible Blocked & Paused
    const tBlocked = createTask(
      graph,
      { title: "Install final diffuser", ball_in_court: "external" },
      { now: NOW, nextId: () => "task_blocked" },
    );
    if (!tBlocked.ok) throw new Error(tBlocked.error.message);
    graph = tBlocked.value.graph;

    const depBlock = addDependency(graph, "task_blocked", "task_via");
    if (!depBlock.ok) throw new Error(depBlock.error.message);
    graph = depBlock.value.graph;

    const hcBlocked = addHasContact(graph, "task_blocked", "contact_1", null);
    if (!hcBlocked.ok) throw new Error(hcBlocked.error.message);
    graph = hcBlocked.value.graph;

    // Direct note on contact_1 so Direct Notes Only has content
    const directNote = addTimelineNote(graph, "contact_1", "Prefers morning calls", {
      now: "2026-04-10T09:00:00Z",
      nextId,
    });
    if (!directNote.ok) throw new Error(directNote.error.message);
    graph = directNote.value.graph;

    const { ctx } = renderDrawer({ graph, drawerStack: ["contact_1"] });

    // Header Activity (N) jump chip scrolls to activity timeline
    const activityChip = screen.getByRole("button", { name: /activity \(2\)/i });
    await user.click(activityChip);
    expect(scrollIntoView).toHaveBeenCalled();

    // via <Bundle> task appears in My Turn with Pin to contact button
    expect(screen.getByText("Confirm duct gauge")).toBeInTheDocument();
    expect(screen.getByText(/via ductwork window/i)).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: /pin to contact/i }));
    expect(ctx.linkContactToEntity).toHaveBeenCalledWith("task_via", "contact_1", null);

    // Blocked & Paused is collapsed by default, expands on click showing blocked task
    const blockedToggle = screen.getByRole("button", { name: /blocked & paused \(1\)/i });
    expect(blockedToggle).toHaveAttribute("aria-expanded", "false");
    expect(screen.queryByText("Install final diffuser")).not.toBeInTheDocument();
    await user.click(blockedToggle);
    expect(blockedToggle).toHaveAttribute("aria-expanded", "true");
    expect(screen.getByText("Install final diffuser")).toBeInTheDocument();

    // Expandable bundle summary uses aria-expanded
    const bundleExpandBtn = screen.getByRole("button", {
      name: /show items in ductwork window/i,
    });
    expect(bundleExpandBtn).toHaveAttribute("aria-expanded", "false");
    await user.click(bundleExpandBtn);
    expect(bundleExpandBtn).toHaveAttribute("aria-expanded", "true");

    // Aggregated Activity Timeline defaults to All Linked Activity with exact scope caption
    expect(
      screen.getByText(
        (_, node) =>
          node?.tagName === "P" &&
          /directly linked items only — open any via <bundle> task/i.test(node.textContent ?? ""),
      ),
    ).toBeInTheDocument();
    expect(screen.getByText("Sent specs by email")).toBeInTheDocument();
    expect(screen.getByText("Prefers morning calls")).toBeInTheDocument();

    // Switch to Direct Notes Only -> updates scope caption and hides linked task note
    await user.click(screen.getByRole("tab", { name: /direct notes only/i }));
    expect(screen.getByText(/notes saved directly on alex rivera only\./i)).toBeInTheDocument();
    expect(screen.queryByText("Sent specs by email")).not.toBeInTheDocument();
    expect(screen.getByText("Prefers morning calls")).toBeInTheDocument();
  });

  it("supports Bundle notes & Contact details calm editors (Save / Discard & Load Latest), Bundle Type, and Gate Unlock Date / Unlock Early (AC-3, AC-6, AC-9)", async () => {
    const user = userEvent.setup();
    const baseGraph = buildRichGraph();

    // 1. Bundle Type immediate commit + Bundle Notes Save
    const { ctx: bundleCtx, unmount: unmountBundle } = renderDrawer({
      graph: baseGraph,
      drawerStack: ["bundle_1"],
    });
    await user.selectOptions(screen.getByLabelText(/bundle type/i), "work_window");
    expect(bundleCtx.updateBundleFields).toHaveBeenCalledWith("bundle_1", { kind: "work_window" });

    await user.click(screen.getByRole("button", { name: /edit notes/i }));
    const notesBox = screen.getByLabelText(/bundle notes/i);
    await user.clear(notesBox);
    await user.type(notesBox, "Include 5-year labor warranty");
    await user.click(screen.getByRole("button", { name: /^save$/i }));
    await waitFor(() => {
      expect(bundleCtx.updateBundleFields).toHaveBeenCalledWith("bundle_1", {
        notes: "Include 5-year labor warranty",
      });
    });
    unmountBundle();

    // 2. Contact details multi-field editor with Save
    const { ctx: contactCtx, unmount: unmountContact } = renderDrawer({
      graph: baseGraph,
      drawerStack: ["contact_1"],
    });
    await user.click(screen.getByRole("button", { name: /edit contact details/i }));
    const roleInput = screen.getByLabelText(/role \/ trade/i);
    await user.clear(roleInput);
    await user.type(roleInput, "Master HVAC Tech");
    await user.click(screen.getByRole("button", { name: /^save$/i }));
    await waitFor(() => {
      expect(contactCtx.updateContactFields).toHaveBeenCalledWith("contact_1", {
        role_or_trade: "Master HVAC Tech",
        phone: "+15551234567",
        email: "alex@example.com",
        notes: "Prefers text",
      });
    });
    unmountContact();

    // 3. Gate Unlock Date immediate commit & Unlock Early label on future-dated unblocked Gate
    let gateGraph = createEmptyGraph();
    const gFuture = createGate(
      gateGraph,
      { title: "HOA Window", unlock_date: "2026-04-20", ball_in_court: "me" },
      { now: NOW, nextId: () => "g_future" },
    );
    if (!gFuture.ok) throw new Error(gFuture.error.message);
    gateGraph = gFuture.value.graph;

    const { ctx: gateCtx } = renderDrawer({
      graph: gateGraph,
      drawerStack: ["g_future"],
    });
    expect(screen.getByRole("button", { name: /unlock early/i })).toBeEnabled();
    fireEvent.change(screen.getByLabelText(/unlock date/i), {
      target: { value: "2026-04-25" },
    });
    expect(gateCtx.updateGateUnlockDate).toHaveBeenCalledWith("g_future", "2026-04-25");
    await user.click(screen.getByRole("button", { name: /clear date/i }));
    expect(gateCtx.updateGateUnlockDate).toHaveBeenCalledWith("g_future", null);
  });

  it("wires RelationshipPicker link/unlink actions inside Drawer and Contact inline My Turn / Check-In actions (AC-8, AC-10)", async () => {
    const user = userEvent.setup();
    let graph = buildRichGraph();
    const tOutreach = createTask(
      graph,
      { title: "Get range hood quote", execution_type: "outreach" },
      { now: NOW, nextId: () => "t_outreach" },
    );
    if (!tOutreach.ok) throw new Error(tOutreach.error.message);
    graph = tOutreach.value.graph;

    // 1. Deliverable Work to Deliver This -> Link existing task (outreach) -> Link as Blocked By instead
    const { ctx: delivCtx, unmount: unmountDeliv } = renderDrawer({
      graph,
      drawerStack: ["deliv_1"],
    });
    await user.click(screen.getByRole("button", { name: /link existing task/i }));
    await user.click(screen.getByRole("button", { name: /get range hood quote/i }));
    await user.click(screen.getByRole("button", { name: /link as blocked by instead/i }));
    expect(delivCtx.addDependencyEdge).not.toHaveBeenCalled();
    await user.click(screen.getByRole("button", { name: /^Link 1 item$/i }));
    await waitFor(() => {
      expect(delivCtx.addDependencyEdge).toHaveBeenCalledWith("deliv_1", "t_outreach");
    });

    // Unlink existing fulfills task_1 via Remove link button
    const removeButtons = screen.getAllByRole("button", { name: /remove link/i });
    const firstRemove = removeButtons[0];
    if (!firstRemove) throw new Error("Expected Remove link button");
    await user.click(firstRemove);
    expect(delivCtx.removeFulfillsEdge).toHaveBeenCalledWith("task_1", "deliv_1");
    unmountDeliv();

    // 2. Contact Detail inline My Turn and Check-In (+2d) on Overdue task
    const { ctx: contactCtx } = renderDrawer({
      graph,
      drawerStack: ["contact_1"],
    });
    await user.click(screen.getByRole("button", { name: /^my turn$/i }));
    expect(contactCtx.takeTurnEntity).toHaveBeenCalledWith("task_waiting");

    await user.click(screen.getByRole("button", { name: /^check-in$/i }));
    await user.click(screen.getByRole("button", { name: "+2d" }));
    expect(contactCtx.updateCheckInDates).toHaveBeenCalledWith(
      [{ id: "task_waiting", entityType: "task" }],
      "2026-04-12",
    );
  });

  it("enables View in Graph for all 6 entity types via navigateToGraph and switches label to Focus only this item when inspecting another item on Graph (AC-1)", async () => {
    const user = userEvent.setup();

    // 1. Desktop fallback calls navigateToGraph with closeInspect: false across all 6 entity types
    restoreViewport = mockViewport("desktop");
    const entityIds = ["space_1", "gate_child", "deliv_1", "task_1", "bundle_1", "contact_1"];
    for (const id of entityIds) {
      const { ctx, unmount } = renderDrawer({
        drawerStack: [id],
        onViewInGraph: undefined,
      });
      await user.click(screen.getByRole("button", { name: /^view in graph$/i }));
      expect(ctx.navigateToGraph).toHaveBeenCalledWith({
        focusId: id,
        push: true,
        closeInspect: false,
      });
      unmount();
    }
    restoreViewport();

    // 2. Mobile fallback closes drawer (closeInspect: true) so Graph is immediately visible
    restoreViewport = mockViewport("mobile");
    const { ctx: mobileCtx, unmount: unmountMobile } = renderDrawer({
      drawerStack: ["space_1"],
      onViewInGraph: undefined,
    });
    await user.click(screen.getByRole("button", { name: /^view in graph$/i }));
    expect(mobileCtx.navigateToGraph).toHaveBeenCalledWith({
      focusId: "space_1",
      push: true,
      closeInspect: true,
    });
    unmountMobile();
    restoreViewport();

    // 3. When on Graph pillar with a different graphFocusId (e.g. Group Focus on space_1), label is "Focus only this item"
    restoreViewport = mockViewport("desktop");
    const { ctx: groupCtx, unmount: unmountGroup } = renderDrawer({
      drawerStack: ["deliv_1"],
      onViewInGraph: undefined,
      route: {
        pillar: "graph",
        focusMode: "queues",
        focusSegment: "do-now",
        calendarStart: null,
        explorePerspective: "spaces",
        inspectId: "deliv_1",
        graphFocusId: "space_1",
        graphMode: "canvas",
      },
    });
    await user.click(screen.getByRole("button", { name: /^focus only this item$/i }));
    expect(groupCtx.navigateToGraph).toHaveBeenCalledWith({
      focusId: "deliv_1",
      push: true,
      closeInspect: false,
    });
    unmountGroup();

    // 4. When graphFocusId already equals inspected entityId, label remains "View in Graph"
    renderDrawer({
      drawerStack: ["deliv_1"],
      onViewInGraph: undefined,
      route: {
        pillar: "graph",
        focusMode: "queues",
        focusSegment: "do-now",
        calendarStart: null,
        explorePerspective: "spaces",
        inspectId: "deliv_1",
        graphFocusId: "deliv_1",
        graphMode: "canvas",
      },
    });
    expect(screen.getByRole("button", { name: /^view in graph$/i })).toBeInTheDocument();
  });

  it("syncs free-text dirty draft state via setDrawerDirty and resets to false on close and unmount (AC-7)", async () => {
    const user = userEvent.setup();
    const setDrawerDirty = vi.fn();
    const ctx = createMockAppContext({
      graph: buildRichGraph(),
      today: TODAY,
      drawerStack: ["task_1"],
      setDrawerDirty,
    });

    const { rerender, unmount } = render(
      <CasaOpsAppContext.Provider value={ctx}>
        <EntityInspectionDrawer />
      </CasaOpsAppContext.Provider>,
    );

    expect(setDrawerDirty).toHaveBeenLastCalledWith(false);

    // Dirty title edit marks drawer dirty
    await user.click(screen.getByRole("button", { name: /edit title/i }));
    await user.type(screen.getByLabelText(/title/i), " updated");
    expect(setDrawerDirty).toHaveBeenLastCalledWith(true);

    // Canceling edit clears dirty state
    await user.click(screen.getByRole("button", { name: /^cancel$/i }));
    expect(setDrawerDirty).toHaveBeenLastCalledWith(false);

    // Dirty description edit marks drawer dirty again; closing drawer resets to false
    await user.click(screen.getByRole("button", { name: /edit description/i }));
    await user.type(screen.getByLabelText(/^description$/i), " extra detail");
    expect(setDrawerDirty).toHaveBeenLastCalledWith(true);

    rerender(
      <CasaOpsAppContext.Provider value={{ ...ctx, drawerStack: [] }}>
        <EntityInspectionDrawer />
      </CasaOpsAppContext.Provider>,
    );
    expect(setDrawerDirty).toHaveBeenLastCalledWith(false);

    // Re-open, dirty again, then unmount -> cleanup resets to false
    rerender(
      <CasaOpsAppContext.Provider value={{ ...ctx, drawerStack: ["task_1"] }}>
        <EntityInspectionDrawer />
      </CasaOpsAppContext.Provider>,
    );
    await user.click(screen.getByRole("button", { name: /edit title/i }));
    await user.type(screen.getByLabelText(/title/i), " draft");
    expect(setDrawerDirty).toHaveBeenLastCalledWith(true);

    unmount();
    expect(setDrawerDirty).toHaveBeenLastCalledWith(false);
  });

  it("adds bottom clearance class when refinement bar is active and yields Escape when discoveryExpansionTaskId is open (AC-3)", () => {
    const { ctx, unmount } = renderDrawer({
      drawerStack: ["task_1"],
      discoveryExpansionTaskId: "task_1",
      refinement: {
        id: 1,
        summary: "Updated",
        targetEntityId: "task_1",
        targetEntityType: "task",
        showDatePresets: false,
        showNoteAction: false,
        canUndo: true,
        undoLabel: "Undo",
        promotions: [],
      },
    });

    const dialog = screen.getByRole("dialog");
    expect(dialog.innerHTML).toContain("bodyWithRefinement");

    fireEvent.keyDown(window, { key: "Escape" });
    expect(ctx.closeInspectEntity).not.toHaveBeenCalled();
    unmount();
  });

  it("supports 1-tap Start / Back to To Do / Back to Planned (including when blocked) and 2-way Task / 3-way Gate Turn segmented controls (AC-6)", async () => {
    const user = userEvent.setup();
    let graph = buildRichGraph();

    // 1. Blocked task (task_2 depends on task_1) can still be Started
    const { ctx: taskCtx, unmount: unmountTask } = renderDrawer({
      graph,
      drawerStack: ["task_2"],
    });
    await user.click(screen.getByRole("button", { name: /^Start$/i }));
    expect(taskCtx.setTaskOrDeliverableInProgress).toHaveBeenCalledWith("task_2", true);
    unmountTask();

    // Task in_progress shows Back to To Do
    let seq = 0;
    const inProgTaskRes = transitionStatus(
      graph,
      "task_1",
      "in_progress",
      { now: NOW, nextId: () => `ip_${++seq}` },
      TODAY,
    );
    if (!inProgTaskRes.ok) throw new Error(inProgTaskRes.error.message);
    graph = inProgTaskRes.value.graph;

    const { ctx: ipTaskCtx, unmount: unmountIpTask } = renderDrawer({
      graph,
      drawerStack: ["task_1"],
    });
    await user.click(screen.getByRole("button", { name: /^Back to To Do$/i }));
    expect(ipTaskCtx.setTaskOrDeliverableInProgress).toHaveBeenCalledWith("task_1", false);
    unmountIpTask();

    // 2. Deliverable Start -> Back to Planned
    const { ctx: delivStartCtx, unmount: unmountDelivStart } = renderDrawer({
      graph,
      drawerStack: ["deliv_1"],
    });
    await user.click(screen.getByRole("button", { name: /^Start$/i }));
    expect(delivStartCtx.setTaskOrDeliverableInProgress).toHaveBeenCalledWith("deliv_1", true);
    unmountDelivStart();

    const inProgDelivRes = transitionStatus(
      graph,
      "deliv_1",
      "in_progress",
      { now: NOW, nextId: () => `ipd_${++seq}` },
      TODAY,
    );
    if (!inProgDelivRes.ok) throw new Error(inProgDelivRes.error.message);
    graph = inProgDelivRes.value.graph;

    const { ctx: delivBackCtx, unmount: unmountDelivBack } = renderDrawer({
      graph,
      drawerStack: ["deliv_1"],
    });
    await user.click(screen.getByRole("button", { name: /^Back to Planned$/i }));
    expect(delivBackCtx.setTaskOrDeliverableInProgress).toHaveBeenCalledWith("deliv_1", false);
    unmountDelivBack();

    // 3. Gate 3-way Turn segmented control preserves follow_up_date on me <-> none, and disables on resolved
    const { ctx: gateCtx, unmount: unmountGate } = renderDrawer({
      graph,
      drawerStack: ["gate_parent"],
    });
    const turnGroup = screen.getByRole("group", { name: /^Turn$/i });
    await user.click(within(turnGroup).getByRole("button", { name: /Passive \/ Date-Driven/i }));
    expect(gateCtx.setEntityBallInCourt).toHaveBeenCalledWith("gate_parent", "none", {
      preserveFollowUpDate: true,
    });
    unmountGate();

    // Resolved task disables Turn segmented control
    renderDrawer({ graph, drawerStack: ["task_done"] });
    const doneTurnGroup = screen.getByRole("group", { name: /^Turn$/i });
    for (const btn of within(doneTurnGroup).getAllByRole("button")) {
      expect(btn).toBeDisabled();
    }
  });

  it("shows early Gate unlock subtitle and persistent unlocked Gate cleanup banner strictly for tasks with 0 other locked gates (AC-6)", async () => {
    const user = userEvent.setup();
    let graph = createEmptyGraph();
    let seq = 0;
    const nextId = () => `gu_${++seq}`;

    // Future-dated locked gate -> calm subtitle
    const gFuture = createGate(
      graph,
      { title: "Spring Window", unlock_date: "2026-04-20", ball_in_court: "none" },
      { now: NOW, nextId: () => "g_future" },
    );
    if (!gFuture.ok) throw new Error(gFuture.error.message);
    graph = gFuture.value.graph;

    const { unmount: unmountFuture } = renderDrawer({ graph, drawerStack: ["g_future"] });
    expect(screen.getByText(/Scheduled for Apr 20 — you can unlock early/i)).toBeInTheDocument();
    unmountFuture();

    // Unlocked gate with 3 open ADVANCES tasks:
    // - t_clean: only pushes g_unlocked (eligible, Mark Done enabled)
    // - t_blocked_clean: only pushes g_unlocked, blocked by t_blocker (eligible, Mark Done disabled with reason)
    // - t_shared: pushes g_unlocked AND still-locked g_future (EXCLUDED from cleanup banner)
    const gUnlocked = createGate(
      graph,
      { title: "Permit Issued" },
      { now: NOW, nextId: () => "g_unlocked" },
    );
    if (!gUnlocked.ok) throw new Error(gUnlocked.error.message);
    graph = gUnlocked.value.graph;

    const tClean = createTask(
      graph,
      { title: "Call city clerk" },
      { now: NOW, nextId: () => "t_clean" },
    );
    if (!tClean.ok) throw new Error(tClean.error.message);
    graph = tClean.value.graph;

    const tBlocker = createTask(
      graph,
      { title: "Scan site plan" },
      { now: NOW, nextId: () => "t_blocker" },
    );
    if (!tBlocker.ok) throw new Error(tBlocker.error.message);
    graph = tBlocker.value.graph;

    const tBlockedClean = createTask(
      graph,
      { title: "Deliver final packet" },
      { now: NOW, nextId: () => "t_blocked_clean" },
    );
    if (!tBlockedClean.ok) throw new Error(tBlockedClean.error.message);
    graph = tBlockedClean.value.graph;

    const tShared = createTask(
      graph,
      { title: "Coordinate shared surveyor" },
      { now: NOW, nextId: () => "t_shared" },
    );
    if (!tShared.ok) throw new Error(tShared.error.message);
    graph = tShared.value.graph;

    const adv1 = addAdvances(graph, "t_clean", "g_unlocked");
    if (!adv1.ok) throw new Error(adv1.error.message);
    graph = adv1.value.graph;

    const adv2 = addAdvances(graph, "t_blocked_clean", "g_unlocked");
    if (!adv2.ok) throw new Error(adv2.error.message);
    graph = adv2.value.graph;

    const depBlk = addDependency(graph, "t_blocked_clean", "t_blocker");
    if (!depBlk.ok) throw new Error(depBlk.error.message);
    graph = depBlk.value.graph;

    const adv3 = addAdvances(graph, "t_shared", "g_unlocked");
    if (!adv3.ok) throw new Error(adv3.error.message);
    graph = adv3.value.graph;

    const adv4 = addAdvances(graph, "t_shared", "g_future");
    if (!adv4.ok) throw new Error(adv4.error.message);
    graph = adv4.value.graph;

    const unlockRes = transitionStatus(
      graph,
      "g_unlocked",
      "unlocked",
      { now: NOW, nextId },
      TODAY,
    );
    if (!unlockRes.ok) throw new Error(unlockRes.error.message);
    graph = unlockRes.value.graph;

    const { ctx } = renderDrawer({ graph, drawerStack: ["g_unlocked"] });

    const cleanupRegion = screen.getByRole("region", { name: /open advancing actions cleanup/i });
    expect(cleanupRegion).toHaveTextContent(
      /This gate is unlocked — 2 actions pushing this gate are still open/i,
    );
    expect(within(cleanupRegion).getByText("Call city clerk")).toBeInTheDocument();
    expect(within(cleanupRegion).getByText("Deliver final packet")).toBeInTheDocument();
    expect(within(cleanupRegion).queryByText("Coordinate shared surveyor")).not.toBeInTheDocument();

    const cleanRow = within(cleanupRegion)
      .getByText("Call city clerk")
      .closest("[data-cleanup-row]");
    const blockedRow = within(cleanupRegion)
      .getByText("Deliver final packet")
      .closest("[data-cleanup-row]");
    expect(cleanRow).not.toBeNull();
    expect(blockedRow).not.toBeNull();

    if (cleanRow !== null) {
      await user.click(
        within(cleanRow as HTMLElement).getByRole("button", { name: /^Mark Done$/i }),
      );
      expect(ctx.completeOrUnlock).toHaveBeenCalledWith("t_clean");
      await user.click(within(cleanRow as HTMLElement).getByRole("button", { name: /^Cancel$/i }));
      expect(ctx.requestCancelEntity).toHaveBeenCalledWith("t_clean");
    }

    if (blockedRow !== null) {
      expect(
        within(blockedRow as HTMLElement).getByRole("button", { name: /^Mark Done$/i }),
      ).toBeDisabled();
      expect(blockedRow).toHaveTextContent(/Blocked by/i);
    }
  });

  it("supports Contact Detail inline Turn toggle on Locked Gates (Take Turn with preserveFollowUpDate), 4000ms No-Teleport Row Hold, Undo badge suppression, and same-bucket Turn badge (AC-6)", async () => {
    vi.useFakeTimers();
    let baseGraph = buildRichGraph();
    const gPassive = createGate(
      baseGraph,
      {
        title: "City Utility Meter",
        ball_in_court: "none",
        follow_up_date: "2026-04-18",
      },
      { now: NOW, nextId: () => "g_passive" },
    );
    if (!gPassive.ok) throw new Error(gPassive.error.message);
    baseGraph = gPassive.value.graph;

    const hcGate = addHasContact(baseGraph, "g_passive", "contact_1", null);
    if (!hcGate.ok) throw new Error(hcGate.error.message);
    baseGraph = hcGate.value.graph;

    // Also add a blocked task linked to contact_1 to verify same-bucket flip shows "Turn: My Turn" (not "Moved to ...")
    const tBlocked = createTask(
      baseGraph,
      { title: "Mount outdoor sensor", ball_in_court: "external" },
      { now: NOW, nextId: () => "t_blocked_same" },
    );
    if (!tBlocked.ok) throw new Error(tBlocked.error.message);
    baseGraph = tBlocked.value.graph;

    const depBlk = addDependency(baseGraph, "t_blocked_same", "task_1");
    if (!depBlk.ok) throw new Error(depBlk.error.message);
    baseGraph = depBlk.value.graph;

    const hcBlk = addHasContact(baseGraph, "t_blocked_same", "contact_1", null);
    if (!hcBlk.ok) throw new Error(hcBlk.error.message);
    baseGraph = hcBlk.value.graph;

    const flippedGateRes = flipBallInCourt(
      baseGraph,
      "g_passive",
      "me",
      { now: NOW, nextId: () => "tl_flip_gate" },
      { follow_up_date: "2026-04-18" },
    );
    if (!flippedGateRes.ok) throw new Error(flippedGateRes.error.message);
    const flippedGateGraph = flippedGateRes.value.graph;

    const flippedBlockedRes = flipBallInCourt(baseGraph, "t_blocked_same", "me", {
      now: NOW,
      nextId: () => "tl_flip_blk",
    });
    if (!flippedBlockedRes.ok) throw new Error(flippedBlockedRes.error.message);
    const flippedBlockedGraph = flippedBlockedRes.value.graph;

    const ctx = createMockAppContext({
      graph: baseGraph,
      today: TODAY,
      drawerStack: ["contact_1"],
    });

    const { rerender, unmount } = render(
      <CasaOpsAppContext.Provider value={ctx}>
        <EntityInspectionDrawer />
      </CasaOpsAppContext.Provider>,
    );

    // 1. Cross-bucket flip (Locked Gates -> My Turn): Take Turn preserves follow_up_date and holds row for 4000ms
    const takeTurnBtn = screen.getByRole("button", { name: /^Take Turn$/i });
    await act(async () => {
      fireEvent.click(takeTurnBtn);
      await Promise.resolve();
    });

    expect(ctx.setEntityBallInCourt).toHaveBeenCalledWith("g_passive", "me", {
      preserveFollowUpDate: true,
    });
    expect(ctx.pushInspectEntity).not.toHaveBeenCalled();

    rerender(
      <CasaOpsAppContext.Provider value={createMockAppContext({ ...ctx, graph: flippedGateGraph })}>
        <EntityInspectionDrawer />
      </CasaOpsAppContext.Provider>,
    );

    expect(screen.getByText(/Moved to My Turn/i)).toBeInTheDocument();

    // 2. Undo within 4000ms (reverting ball_in_court back to "none") immediately suppresses the stale "Moved to ..." badge
    rerender(
      <CasaOpsAppContext.Provider value={createMockAppContext({ ...ctx, graph: baseGraph })}>
        <EntityInspectionDrawer />
      </CasaOpsAppContext.Provider>,
    );
    expect(screen.queryByText(/Moved to My Turn/i)).not.toBeInTheDocument();

    // Re-trigger Take Turn and verify 4000ms expiry settles cleanly
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: /^Take Turn$/i }));
      await Promise.resolve();
    });
    rerender(
      <CasaOpsAppContext.Provider value={createMockAppContext({ ...ctx, graph: flippedGateGraph })}>
        <EntityInspectionDrawer />
      </CasaOpsAppContext.Provider>,
    );
    expect(screen.getByText(/Moved to My Turn/i)).toBeInTheDocument();
    act(() => {
      vi.advanceTimersByTime(3999);
    });
    expect(screen.getByText(/Moved to My Turn/i)).toBeInTheDocument();
    act(() => {
      vi.advanceTimersByTime(1);
    });
    expect(screen.queryByText(/Moved to My Turn/i)).not.toBeInTheDocument();

    // 3. Same-bucket flip inside Blocked & Paused shows "Turn: My Turn" and never claims "Moved to ..."
    rerender(
      <CasaOpsAppContext.Provider value={createMockAppContext({ ...ctx, graph: baseGraph })}>
        <EntityInspectionDrawer />
      </CasaOpsAppContext.Provider>,
    );
    fireEvent.click(screen.getByRole("button", { name: /blocked & paused \(1\)/i }));
    const blockedRow = screen.getByText("Mount outdoor sensor").closest("div")?.parentElement;
    expect(blockedRow).toBeTruthy();
    if (blockedRow !== null && blockedRow !== undefined) {
      await act(async () => {
        fireEvent.click(within(blockedRow).getByRole("button", { name: /^My Turn$/i }));
        await Promise.resolve();
      });
    }
    rerender(
      <CasaOpsAppContext.Provider
        value={createMockAppContext({ ...ctx, graph: flippedBlockedGraph })}
      >
        <EntityInspectionDrawer />
      </CasaOpsAppContext.Provider>,
    );
    expect(screen.getByText("Turn: My Turn")).toBeInTheDocument();
    expect(screen.queryByText(/Moved to/i)).not.toBeInTheDocument();

    unmount();
    vi.useRealTimers();
  });

  it("hides expanded Check-In Date editor immediately if the inspected entity becomes resolved", async () => {
    const user = userEvent.setup();
    const initialGraph = buildRichGraph();
    const ctx = createMockAppContext({
      graph: initialGraph,
      today: TODAY,
      drawerStack: ["task_waiting"],
    });

    const { rerender } = render(
      <CasaOpsAppContext.Provider value={ctx}>
        <EntityInspectionDrawer />
      </CasaOpsAppContext.Provider>,
    );

    await user.click(screen.getByRole("button", { name: /edit check-in date/i }));
    expect(screen.getByLabelText(/^check-in date$/i)).toBeInTheDocument();

    // Resolve task_waiting -> Check-In Date editor panel must hide and toggle button must disable
    const doneRes = transitionStatus(
      initialGraph,
      "task_waiting",
      "done",
      { now: NOW, nextId: () => "tl_done_wait" },
      TODAY,
    );
    if (!doneRes.ok) throw new Error(doneRes.error.message);

    rerender(
      <CasaOpsAppContext.Provider
        value={createMockAppContext({ ...ctx, graph: doneRes.value.graph })}
      >
        <EntityInspectionDrawer />
      </CasaOpsAppContext.Provider>,
    );

    expect(screen.queryByLabelText(/^check-in date$/i)).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: /edit check-in date/i })).toBeDisabled();
  });

  it("wires ActivityTimelineSection dirty-draft guard and remote-deleted recovery text preservation (AC-7)", async () => {
    const user = userEvent.setup();
    const initialGraph = buildRichGraph();
    const ctx = createMockAppContext({
      graph: initialGraph,
      today: TODAY,
      drawerStack: ["task_1"],
    });

    const { rerender } = render(
      <CasaOpsAppContext.Provider value={ctx}>
        <EntityInspectionDrawer />
      </CasaOpsAppContext.Provider>,
    );

    const composer = screen.getByLabelText(/add activity note for buy duct adapter/i);
    await user.type(composer, "Unsent field measurement note");
    expect(ctx.setDrawerDirty).toHaveBeenLastCalledWith(true);

    // Closing drawer prompts discard confirmation
    await user.click(screen.getByRole("button", { name: /close drawer/i }));
    expect(screen.getByText(/discard unsaved changes\?/i)).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: /keep editing/i }));

    // Remote deletion preserves timeline composer text in read-only recovery banner
    const delRes = deleteEntity(initialGraph, "task_1", { now: NOW });
    if (!delRes.ok) throw new Error(delRes.error.message);
    rerender(
      <CasaOpsAppContext.Provider value={{ ...ctx, graph: delRes.value.graph }}>
        <EntityInspectionDrawer />
      </CasaOpsAppContext.Provider>,
    );

    expect(
      screen.getByText(/this item was deleted in another tab — copy your text before closing/i),
    ).toBeInTheDocument();
    expect(screen.getByDisplayValue("Unsent field measurement note")).toHaveAttribute("readonly");
  });

  it("renders errorNotice alert banner with dismiss button visibly inside the drawer body", async () => {
    const user = userEvent.setup();
    const dismissErrorNotice = vi.fn();
    const initialGraph = buildRichGraph();

    const ctx = createMockAppContext({
      graph: initialGraph,
      today: TODAY,
      drawerStack: ["task_1"],
      errorNotice: "Storage quota exceeded while saving dependency",
      dismissErrorNotice,
    });

    render(
      <CasaOpsAppContext.Provider value={ctx}>
        <EntityInspectionDrawer />
      </CasaOpsAppContext.Provider>,
    );

    const alertBanner = screen.getByRole("alert");
    expect(alertBanner).toHaveTextContent(/storage quota exceeded while saving dependency/i);

    const dismissBtn = within(alertBanner).getByRole("button", { name: /dismiss error/i });
    await user.click(dismissBtn);
    expect(dismissErrorNotice).toHaveBeenCalledTimes(1);
  });

  it("opens RelationshipPicker and calls addDependencyEdge when linking Blocked By prerequisite", async () => {
    const user = userEvent.setup();
    const addDependencyEdge = vi.fn(async () => true);
    const initialGraph = buildRichGraph();
    const gateRes = createGate(
      initialGraph,
      { title: "Permit Clearance", ball_in_court: "me" },
      { now: NOW, nextId: () => "gate_test" },
    );
    if (!gateRes.ok) throw new Error(gateRes.error.message);

    const ctx = createMockAppContext({
      graph: gateRes.value.graph,
      today: TODAY,
      drawerStack: ["task_1"],
      addDependencyEdge,
    });

    render(
      <CasaOpsAppContext.Provider value={ctx}>
        <EntityInspectionDrawer />
      </CasaOpsAppContext.Provider>,
    );

    // Click + Link in Blocked By section
    const blockedByHeader = screen.getByRole("heading", { name: /blocked by/i });
    const blockedBySection = blockedByHeader.closest("section");
    if (blockedBySection === null) {
      throw new Error("Blocked by section not found");
    }
    const linkButton = within(blockedBySection).getByRole("button", { name: /\+ link/i });
    await user.click(linkButton);

    // Picker should be open as Layer 5 modal dialog
    const pickerDialog = screen.getByRole("dialog", { name: /link prerequisite/i });
    expect(pickerDialog).toBeInTheDocument();

    // Stage candidate (no mutation until confirmed)
    const candidateBtn = within(pickerDialog).getByRole("button", { name: /permit clearance/i });
    await user.click(candidateBtn);
    expect(addDependencyEdge).not.toHaveBeenCalled();

    // Explicit confirm commits the staged edge
    await user.click(within(pickerDialog).getByRole("button", { name: /^Link 1 item$/i }));
    await waitFor(() => {
      expect(addDependencyEdge).toHaveBeenCalledWith("task_1", "gate_test");
    });
  });

  it("commits multiple staged Blocked By prerequisites atomically via addRelationshipEdges", async () => {
    const user = userEvent.setup();
    const addRelationshipEdges = vi.fn(async () => true);
    let graph = buildRichGraph();
    const gateA = createGate(
      graph,
      { title: "Permit Alpha", ball_in_court: "me" },
      { now: NOW, nextId: () => "gate_a" },
    );
    if (!gateA.ok) throw new Error(gateA.error.message);
    graph = gateA.value.graph;
    const gateB = createGate(
      graph,
      { title: "Permit Beta", ball_in_court: "me" },
      { now: NOW, nextId: () => "gate_b" },
    );
    if (!gateB.ok) throw new Error(gateB.error.message);
    graph = gateB.value.graph;

    const ctx = createMockAppContext({
      graph,
      today: TODAY,
      drawerStack: ["task_1"],
      addRelationshipEdges,
    });

    render(
      <CasaOpsAppContext.Provider value={ctx}>
        <EntityInspectionDrawer />
      </CasaOpsAppContext.Provider>,
    );

    const blockedBySection = screen
      .getByRole("heading", { name: /blocked by/i })
      .closest("section");
    if (blockedBySection === null) throw new Error("Blocked by section not found");
    await user.click(within(blockedBySection).getByRole("button", { name: /\+ link/i }));

    const pickerDialog = screen.getByRole("dialog", { name: /link prerequisite/i });
    await user.click(within(pickerDialog).getByRole("button", { name: /permit alpha/i }));
    await user.click(within(pickerDialog).getByRole("button", { name: /permit beta/i }));
    expect(addRelationshipEdges).not.toHaveBeenCalled();

    await user.click(within(pickerDialog).getByRole("button", { name: /^Link 2 items$/i }));
    await waitFor(() => {
      expect(addRelationshipEdges).toHaveBeenCalledTimes(1);
    });
    expect(addRelationshipEdges).toHaveBeenCalledWith(
      [
        { kind: "depends_on", fromId: "task_1", toId: "gate_a" },
        { kind: "depends_on", fromId: "task_1", toId: "gate_b" },
      ],
      expect.objectContaining({
        summary: "Linked 2 prerequisites",
        undoLabel: "Link 2 items",
        targetEntityId: "task_1",
      }),
    );
  });

  it("AC-6: renders Scheduled Date picker, quick presets, and helper text on Task Detail only (never Gate Detail) and persists via commitAtomicGraphChange", async () => {
    const user = userEvent.setup();
    const initialGraph = buildRichGraph();
    const commitAtomicGraphChange = vi.fn(async (mutator, buildMeta) => {
      const res = mutator(initialGraph, { now: NOW, nextId: () => "id_1" }, TODAY);
      if (!res.ok) {
        return { ok: false as const, message: res.error.message, domainError: res.error };
      }
      buildMeta(res.value);
      return { ok: true as const, output: res.value };
    });

    const { unmount } = renderDrawer({
      graph: initialGraph,
      drawerStack: ["task_1"],
      commitAtomicGraphChange,
    });

    expect(
      screen.getByText("Planned visit or work date — can still be prepped or finished early."),
    ).toBeInTheDocument();

    const scheduledInput = screen.getByLabelText(/^Scheduled Date$/i);
    expect(scheduledInput).toHaveValue("");

    // Preset Today -> 2026-04-10
    await user.click(screen.getByRole("button", { name: /^Today$/i }));
    await waitFor(() => {
      expect(commitAtomicGraphChange).toHaveBeenCalledTimes(1);
    });
    const firstCallMutator = commitAtomicGraphChange.mock.calls[0]?.[0];
    expect(firstCallMutator).toBeDefined();
    if (firstCallMutator !== undefined) {
      const out = firstCallMutator(initialGraph, { now: NOW, nextId: () => "id_1" }, TODAY);
      expect(out.ok).toBe(true);
      if (out.ok) {
        expect(out.value.graph.tasks.task_1?.scheduled_date).toBe("2026-04-10");
      }
    }

    // Preset Tomorrow -> 2026-04-11
    await user.click(screen.getByRole("button", { name: /^Tomorrow$/i }));
    await waitFor(() => {
      expect(commitAtomicGraphChange).toHaveBeenCalledTimes(2);
    });
    const secondCallMutator = commitAtomicGraphChange.mock.calls[1]?.[0];
    if (secondCallMutator !== undefined) {
      const out = secondCallMutator(initialGraph, { now: NOW, nextId: () => "id_1" }, TODAY);
      expect(out.ok).toBe(true);
      if (out.ok) {
        expect(out.value.graph.tasks.task_1?.scheduled_date).toBe("2026-04-11");
      }
    }

    // Preset +1w -> 2026-04-17
    await user.click(screen.getByRole("button", { name: /Schedule \+1w/i }));
    await waitFor(() => {
      expect(commitAtomicGraphChange).toHaveBeenCalledTimes(3);
    });
    const thirdCallMutator = commitAtomicGraphChange.mock.calls[2]?.[0];
    if (thirdCallMutator !== undefined) {
      const out = thirdCallMutator(initialGraph, { now: NOW, nextId: () => "id_1" }, TODAY);
      expect(out.ok).toBe(true);
      if (out.ok) {
        expect(out.value.graph.tasks.task_1?.scheduled_date).toBe("2026-04-17");
      }
    }

    // Direct date input change
    fireEvent.change(scheduledInput, { target: { value: "2026-04-22" } });
    await waitFor(() => {
      expect(commitAtomicGraphChange).toHaveBeenCalledTimes(4);
    });
    unmount();

    // Clear preset when scheduled_date is already set
    const withDateRes = updateTask(
      initialGraph,
      "task_1",
      { scheduled_date: "2026-04-22" },
      { now: NOW },
    );
    if (!withDateRes.ok) throw new Error(withDateRes.error.message);
    const clearCommit = vi.fn(async (mutator, buildMeta) => {
      const res = mutator(withDateRes.value.graph, { now: NOW, nextId: () => "id_1" }, TODAY);
      if (!res.ok) {
        return { ok: false as const, message: res.error.message, domainError: res.error };
      }
      buildMeta(res.value);
      return { ok: true as const, output: res.value };
    });
    const { unmount: unmountClear } = renderDrawer({
      graph: withDateRes.value.graph,
      drawerStack: ["task_1"],
      commitAtomicGraphChange: clearCommit,
    });
    await user.click(screen.getByRole("button", { name: /Clear scheduled date/i }));
    await waitFor(() => {
      expect(clearCommit).toHaveBeenCalledTimes(1);
    });
    const clearMutator = clearCommit.mock.calls[0]?.[0];
    if (clearMutator !== undefined) {
      const out = clearMutator(withDateRes.value.graph, { now: NOW, nextId: () => "id_1" }, TODAY);
      expect(out.ok).toBe(true);
      if (out.ok) {
        expect(out.value.graph.tasks.task_1?.scheduled_date).toBeNull();
      }
    }
    unmountClear();

    // Gate Detail NEVER renders Scheduled Date
    renderDrawer({ graph: initialGraph, drawerStack: ["gate_parent"] });
    expect(screen.queryByLabelText(/^Scheduled Date$/i)).not.toBeInTheDocument();
  });

  it("AC-5: displays Date-Clash Warning Banner on Task Detail with 1-tap Move to <recommended_clear_date> and Inspect Blocker", async () => {
    const user = userEvent.setup();
    let graph = createEmptyGraph();

    const g1 = createGate(
      graph,
      { title: "City Electrical Permit", unlock_date: "2026-05-18", ball_in_court: "none" },
      { now: NOW, nextId: () => "gt_clash" },
    );
    if (!g1.ok) throw new Error(g1.error.message);
    graph = g1.value.graph;

    const g2 = createGate(
      graph,
      { title: "Materials Delivery", unlock_date: "2026-05-15", ball_in_court: "none" },
      { now: NOW, nextId: () => "gt_other" },
    );
    if (!g2.ok) throw new Error(g2.error.message);
    graph = g2.value.graph;

    const tk = createTask(
      graph,
      { title: "Install recessed lights", scheduled_date: "2026-05-12", execution_type: "vendor" },
      { now: NOW, nextId: () => "tk_clash" },
    );
    if (!tk.ok) throw new Error(tk.error.message);
    graph = tk.value.graph;

    const dep1 = addDependency(graph, "tk_clash", "gt_clash");
    if (!dep1.ok) throw new Error(dep1.error.message);
    graph = dep1.value.graph;

    const dep2 = addDependency(graph, "tk_clash", "gt_other");
    if (!dep2.ok) throw new Error(dep2.error.message);
    graph = dep2.value.graph;

    const commitAtomicGraphChange = vi.fn(async (mutator, buildMeta) => {
      const res = mutator(graph, { now: NOW, nextId: () => "id_1" }, TODAY);
      if (!res.ok) {
        return { ok: false as const, message: res.error.message, domainError: res.error };
      }
      buildMeta(res.value);
      return { ok: true as const, output: res.value };
    });

    const { ctx } = renderDrawer({
      graph,
      drawerStack: ["tk_clash"],
      commitAtomicGraphChange,
    });

    const clashBanner = screen.getByRole("region", { name: /schedule date clash/i });
    expect(within(clashBanner).getByText(/City Electrical Permit/i)).toBeInTheDocument();
    expect(within(clashBanner).getByText(/\+1 other blocker/i)).toBeInTheDocument();

    await user.click(within(clashBanner).getByRole("button", { name: /Inspect Blocker/i }));
    expect(ctx.pushInspectEntity).toHaveBeenCalledWith("gt_clash");

    await user.click(within(clashBanner).getByRole("button", { name: /Move to May 18/i }));
    await waitFor(() => {
      expect(commitAtomicGraphChange).toHaveBeenCalledTimes(1);
    });
    const mutator = commitAtomicGraphChange.mock.calls[0]?.[0];
    if (mutator !== undefined) {
      const out = mutator(graph, { now: NOW, nextId: () => "id_1" }, TODAY);
      expect(out.ok).toBe(true);
      if (out.ok) {
        expect(out.value.graph.tasks.tk_clash?.scheduled_date).toBe("2026-05-18");
      }
    }
  });

  it("AC-6: shows calm hidden-from-Calendar deferral notice in Paused banner for dated deferred tasks only", () => {
    let graph = createEmptyGraph();
    let seq = 0;
    const nextId = () => `dn_${++seq}`;

    const dated = createTask(
      graph,
      { title: "Paint hallway", scheduled_date: "2026-05-14" },
      { now: NOW, nextId: () => "tk_dated_def" },
    );
    if (!dated.ok) throw new Error(dated.error.message);
    graph = dated.value.graph;

    const undated = createTask(
      graph,
      { title: "Sort garage bins" },
      { now: NOW, nextId: () => "tk_undated_def" },
    );
    if (!undated.ok) throw new Error(undated.error.message);
    graph = undated.value.graph;

    const effDatedChild = createTask(
      graph,
      {
        title: "Confirm paint delivery",
        parent_id: "tk_undated_def",
        follow_up_date: "2026-05-16",
      },
      { now: NOW, nextId: () => "tk_eff_dated" },
    );
    if (!effDatedChild.ok) throw new Error(effDatedChild.error.message);
    graph = effDatedChild.value.graph;

    const effUndatedChild = createTask(
      graph,
      { title: "Label storage shelves", parent_id: "tk_undated_def" },
      { now: NOW, nextId: () => "tk_eff_undated" },
    );
    if (!effUndatedChild.ok) throw new Error(effUndatedChild.error.message);
    graph = effUndatedChild.value.graph;

    const defDated = transitionStatus(
      graph,
      "tk_dated_def",
      "deferred",
      { now: NOW, nextId },
      TODAY,
    );
    if (!defDated.ok) throw new Error(defDated.error.message);
    graph = defDated.value.graph;

    const defUndated = transitionStatus(
      graph,
      "tk_undated_def",
      "deferred",
      { now: NOW, nextId },
      TODAY,
    );
    if (!defUndated.ok) throw new Error(defUndated.error.message);
    graph = defUndated.value.graph;

    const { unmount } = renderDrawer({ graph, drawerStack: ["tk_dated_def"] });
    expect(
      screen.getByText("Deferred — hidden from Calendar and reminders until resumed."),
    ).toBeInTheDocument();
    unmount();

    const { unmount: unmountUndated } = renderDrawer({ graph, drawerStack: ["tk_undated_def"] });
    expect(
      screen.queryByText("Deferred — hidden from Calendar and reminders until resumed."),
    ).not.toBeInTheDocument();
    unmountUndated();

    // Effectively deferred dated child shows the notice inside Effectively paused status banner
    const { unmount: unmountEffDated } = renderDrawer({ graph, drawerStack: ["tk_eff_dated"] });
    const effBanner = screen.getByRole("region", { name: /effectively paused status/i });
    expect(
      within(effBanner).getByText("Deferred — hidden from Calendar and reminders until resumed."),
    ).toBeInTheDocument();
    unmountEffDated();

    // Effectively deferred undated child omits the notice
    const { unmount: unmountEffUndated } = renderDrawer({ graph, drawerStack: ["tk_eff_undated"] });
    expect(
      screen.queryByText("Deferred — hidden from Calendar and reminders until resumed."),
    ).not.toBeInTheDocument();
    unmountEffUndated();

    // Effectively deferred scheduled child blocked by a future Gate must NOT render date-clash warning
    const gateRes = createGate(
      graph,
      { id: "gt_future_clash", title: "Future Permit", unlock_date: "2026-04-25" },
      { now: NOW, nextId },
    );
    if (!gateRes.ok) throw new Error(gateRes.error.message);
    const depRes = addDependency(gateRes.value.graph, "tk_eff_dated", "gt_future_clash");
    if (!depRes.ok) throw new Error(depRes.error.message);

    renderDrawer({ graph: depRes.value.graph, drawerStack: ["tk_eff_dated"] });
    expect(screen.queryByText(/Move to/i)).not.toBeInTheDocument();
    expect(screen.queryByText(/scheduled before/i)).not.toBeInTheDocument();
  });

  it("recurring Task Detail: supports inline Mark done bar (keeping drawer open), backdated Done on, Skip cycle, Pause, and overflow Retire / Convert to one-time", async () => {
    const user = userEvent.setup();
    let seq = 0;
    const ctx = { now: NOW, nextId: () => `rec_${++seq}` };
    let graph = createEmptyGraph();
    const sp = createSpace(graph, { id: "sp_kit", title: "Kitchen" }, ctx);
    if (!sp.ok) throw new Error(sp.error.message);
    graph = sp.value.graph;

    const tk = createTask(
      graph,
      {
        id: "tk_filter",
        title: "Replace HVAC filter",
        scheduled_date: "2026-04-07",
        recurrence: { mode: "after_completion", interval: 3, unit: "month" },
      },
      ctx,
    );
    if (!tk.ok) throw new Error(tk.error.message);
    graph = tk.value.graph;

    const completeRecurringTask = vi.fn().mockResolvedValue({ ok: true, output: {} });
    const skipRecurringTask = vi.fn().mockResolvedValue({ ok: true, output: {} });
    const requestDeferEntity = vi.fn().mockResolvedValue(undefined);
    const requestCancelEntity = vi.fn().mockResolvedValue(undefined);
    const updateTaskFields = vi.fn().mockResolvedValue(true);

    renderDrawer({
      graph,
      drawerStack: ["tk_filter"],
      completeRecurringTask,
      skipRecurringTask,
      requestDeferEntity,
      requestCancelEntity,
      updateTaskFields,
    });

    // Header cues: schedule summary pill + overdue badge
    expect(screen.getAllByText("Every 3 months after done").length).toBeGreaterThanOrEqual(1);
    expect(screen.getByText("Overdue 3d")).toBeInTheDocument();

    // Open inline Mark done bar inside drawer, backdate to 2026-04-08, add note, and confirm
    await user.click(screen.getByRole("button", { name: /^Mark done$/i }));
    expect(
      screen.getByText(/Store reusable part numbers or model specs in Description or Specs/i),
    ).toBeInTheDocument();
    expect(
      screen.getByRole("button", { name: /Confirm for today \(2026-04-10\)/i }),
    ).toBeInTheDocument();

    fireEvent.change(screen.getByLabelText("Done on"), { target: { value: "2026-04-08" } });
    expect(screen.getByText(/Next due: Jul 8/i)).toBeInTheDocument();
    await user.type(screen.getByLabelText("Completion note"), "MERV 11 16x25");
    await user.click(screen.getByRole("button", { name: /Confirm for 2026-04-08/i }));

    expect(completeRecurringTask).toHaveBeenCalledWith("tk_filter", {
      completed_on: "2026-04-08",
      note: "MERV 11 16x25",
    });
    // Drawer stays open!
    expect(screen.getByRole("dialog")).toBeInTheDocument();

    // Skip cycle inline bar
    await user.click(screen.getByRole("button", { name: /^Skip cycle$/i }));
    await user.type(screen.getByLabelText("Skip note"), "Still clean");
    await user.click(screen.getByRole("button", { name: /Confirm skip/i }));
    expect(skipRecurringTask).toHaveBeenCalledWith("tk_filter", "Still clean");

    // Pause routine
    await user.click(screen.getByRole("button", { name: /^Pause routine$/i }));
    expect(requestDeferEntity).toHaveBeenCalledWith("tk_filter");

    // Overflow menu exposes Retire routine and Convert to one-time task
    await user.click(screen.getByRole("button", { name: "More actions" }));
    expect(screen.getByRole("menuitem", { name: "Retire routine" })).toBeInTheDocument();
    await user.click(screen.getByRole("menuitem", { name: "Convert to one-time task" }));
    expect(updateTaskFields).toHaveBeenCalledWith("tk_filter", { recurrence: null });
  });

  it("recurring Task Detail: handles needs_schedule with fixed_calendar anchor snap, Paused/Retired catch-up popovers, and Blocked disabled state", async () => {
    const user = userEvent.setup();
    let seq = 0;
    const ctx = { now: NOW, nextId: () => `rc2_${++seq}` };
    let graph = createEmptyGraph();

    const dlDone = createDeliverable(graph, { id: "dl_gutter", title: "Install Rain Gutter" }, ctx);
    if (!dlDone.ok) throw new Error(dlDone.error.message);
    graph = dlDone.value.graph;
    const doneRes = transitionStatus(graph, "dl_gutter", "done", ctx, TODAY);
    if (!doneRes.ok) throw new Error(doneRes.error.message);
    graph = doneRes.value.graph;

    const tkNeeds = createTask(
      graph,
      {
        id: "tk_needs",
        title: "Clean gutters",
        scheduled_date: null,
        recurrence: {
          mode: "fixed_calendar",
          interval: 1,
          unit: "year",
          month: 10,
          day_of_month: 15,
          anchor_date: "2026-10-15",
        },
      },
      ctx,
    );
    if (!tkNeeds.ok) throw new Error(tkNeeds.error.message);
    graph = tkNeeds.value.graph;
    const depDone = addDependency(graph, "tk_needs", "dl_gutter");
    if (!depDone.ok) throw new Error(depDone.error.message);
    graph = depDone.value.graph;

    let committedGraph = graph;
    const commitAtomicGraphChange = vi.fn().mockImplementation(async (mutator) => {
      const res = mutator(committedGraph, ctx, TODAY);
      if (res.ok) {
        committedGraph = res.value.graph;
        return { ok: true, output: res.value };
      }
      return { ok: false, message: res.error.message };
    });

    const { unmount } = renderDrawer({
      graph,
      drawerStack: ["tk_needs"],
      commitAtomicGraphChange,
    });

    expect(
      screen.getByText(/Ready — Install Rain Gutter finished\. Pick your first due date/i),
    ).toBeInTheDocument();
    // Custom date snaps fixed_calendar anchor_date per §2.1
    fireEvent.change(screen.getByLabelText("First due date"), { target: { value: "2026-11-01" } });
    await user.click(screen.getByRole("button", { name: "Set date" }));
    expect(committedGraph.tasks.tk_needs?.scheduled_date).toBe("2026-11-01");
    expect(
      committedGraph.tasks.tk_needs?.recurrence?.mode === "fixed_calendar"
        ? committedGraph.tasks.tk_needs.recurrence.anchor_date
        : null,
    ).toBe("2026-11-01");
    unmount();

    // Paused overdue routine opens RoutineCatchUpPopover on Resume routine
    const tkPaused = createTask(
      graph,
      {
        id: "tk_paused",
        title: "Descale espresso machine",
        scheduled_date: "2026-03-20",
        recurrence: { mode: "after_completion", interval: 1, unit: "month" },
      },
      ctx,
    );
    if (!tkPaused.ok) throw new Error(tkPaused.error.message);
    const pausedRes = transitionStatus(tkPaused.value.graph, "tk_paused", "deferred", ctx, TODAY);
    if (!pausedRes.ok) throw new Error(pausedRes.error.message);
    const resumeOrReopenRoutine = vi.fn().mockResolvedValue({ ok: true, output: {} });

    const { unmount: unmountPaused } = renderDrawer({
      graph: pausedRes.value.graph,
      drawerStack: ["tk_paused"],
      resumeOrReopenRoutine,
    });
    expect(
      screen.getByText("Routine paused — hidden from Do Now, Calendar, and reminders."),
    ).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Resume routine" }));
    await user.click(screen.getByRole("button", { name: /Start next on Apr 10/i }));
    expect(resumeOrReopenRoutine).toHaveBeenCalledWith("tk_paused", TODAY);
    unmountPaused();

    // Retired routine opens RoutineCatchUpPopover on Reopen routine
    const retiredRes = transitionStatus(tkPaused.value.graph, "tk_paused", "canceled", ctx, TODAY);
    if (!retiredRes.ok) throw new Error(retiredRes.error.message);
    const { unmount: unmountRetired } = renderDrawer({
      graph: retiredRes.value.graph,
      drawerStack: ["tk_paused"],
      resumeOrReopenRoutine,
    });
    expect(
      screen.getByText("Routine retired — past maintenance history is preserved."),
    ).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: /Reopen routine/i }));
    await user.click(screen.getByRole("button", { name: /Keep overdue/i }));
    expect(resumeOrReopenRoutine).toHaveBeenLastCalledWith("tk_paused", "2026-03-20");
    unmountRetired();

    // Blocked dateless routine disables Mark done & Skip cycle and shows calm Waiting on renovation badge (never Needs due date)
    const dlOpen = createDeliverable(graph, { id: "dl_open", title: "Replace roof" }, ctx);
    if (!dlOpen.ok) throw new Error(dlOpen.error.message);
    const depOpen = addDependency(dlOpen.value.graph, "tk_needs", "dl_open");
    if (!depOpen.ok) throw new Error(depOpen.error.message);
    const { unmount: unmountBlockedDateless } = renderDrawer({
      graph: depOpen.value.graph,
      drawerStack: ["tk_needs"],
    });
    expect(screen.getByRole("button", { name: /^Mark done$/i })).toBeDisabled();
    expect(screen.getByRole("button", { name: /^Skip cycle$/i })).toBeDisabled();
    expect(screen.getByText("Waiting on renovation")).toBeInTheDocument();
    expect(screen.queryByText("Needs due date")).not.toBeInTheDocument();
    unmountBlockedDateless();

    // Blocked past-dated routine shows neutral Blocked · Mar 20 badge (never Overdue Xd)
    const tkBlockedPast = createTask(
      dlOpen.value.graph,
      {
        id: "tk_blocked_past",
        title: "Seal roof vents",
        scheduled_date: "2026-03-20",
        recurrence: { mode: "after_completion", interval: 6, unit: "month" },
      },
      ctx,
    );
    if (!tkBlockedPast.ok) throw new Error(tkBlockedPast.error.message);
    const depPast = addDependency(tkBlockedPast.value.graph, "tk_blocked_past", "dl_open");
    if (!depPast.ok) throw new Error(depPast.error.message);
    renderDrawer({ graph: depPast.value.graph, drawerStack: ["tk_blocked_past"] });
    expect(screen.getByText("Blocked · Mar 20")).toBeInTheDocument();
    expect(screen.queryByText(/Overdue/i)).not.toBeInTheDocument();
  });

  it("recurring Task Detail: shows inline mobile-safe Repeat ineligibility reasons, Scheduled Date rules, Target Fixtures + Show on Map, and persistent Maintenance History", async () => {
    const user = userEvent.setup();
    let seq = 0;
    const ctx = { now: NOW, nextId: () => `rc3_${++seq}` };
    let graph = createEmptyGraph();

    const sp = createSpace(graph, { id: "sp_kit", title: "Kitchen" }, ctx);
    if (!sp.ok) throw new Error(sp.error.message);
    graph = sp.value.graph;

    const fx = createFixture(
      graph,
      { id: "fx_fridge", title: "Fridge", space_id: "sp_kit", kind: "appliance" },
      ctx,
    );
    if (!fx.ok) throw new Error(fx.error.message);
    graph = fx.value.graph;

    graph = {
      ...graph,
      floor_plans: [
        {
          id: "fp_1",
          label: "Main Floor",
          order: 0,
          media: {
            id: "m_1",
            mime: "image/png",
            width: 1000,
            height: 800,
            byte_size: 1024,
            sha256: "abc123",
          },
        },
      ],
      regions: [
        {
          id: "rg_fridge",
          floor_id: "fp_1",
          kind: "component",
          status: "confirmed",
          bound_entity_id: "fx_fridge",
          label: "Fridge",
          polygon: [
            [0.1, 0.1],
            [0.2, 0.1],
            [0.2, 0.2],
            [0.1, 0.2],
          ],
        },
      ],
    };

    const dl = createDeliverable(graph, { id: "dl_1", title: "Cabinets" }, ctx);
    if (!dl.ok) throw new Error(dl.error.message);
    graph = dl.value.graph;

    const gt = createGate(graph, { id: "gt_1", title: "Permit" }, ctx);
    if (!gt.ok) throw new Error(gt.error.message);
    graph = gt.value.graph;

    // 1. FULFILLS ineligibility
    const tFul = createTask(graph, { id: "t_ful", title: "Install cabinets" }, ctx);
    if (!tFul.ok) throw new Error(tFul.error.message);
    const fulEdge = addFulfills(tFul.value.graph, "t_ful", "dl_1");
    if (!fulEdge.ok) throw new Error(fulEdge.error.message);
    graph = fulEdge.value.graph;

    const { unmount: u1 } = renderDrawer({ graph, drawerStack: ["t_ful"] });
    expect(
      screen.getByText(
        "Tasks linked to a renovation item can't repeat. Unlink the renovation item below or create a separate routine.",
      ),
    ).toBeInTheDocument();
    u1();

    // 2. ADVANCES ineligibility
    const tAdv = createTask(graph, { id: "t_adv", title: "Call inspector" }, ctx);
    if (!tAdv.ok) throw new Error(tAdv.error.message);
    const advEdge = addAdvances(tAdv.value.graph, "t_adv", "gt_1");
    if (!advEdge.ok) throw new Error(advEdge.error.message);
    graph = advEdge.value.graph;

    const { unmount: u2 } = renderDrawer({ graph, drawerStack: ["t_adv"] });
    expect(
      screen.getByText(
        "Tasks advancing an external hold can't repeat. Create a separate routine instead.",
      ),
    ).toBeInTheDocument();
    u2();

    // 3. PARENT_OF ineligibility
    const tParent = createTask(graph, { id: "t_par", title: "Paint room" }, ctx);
    if (!tParent.ok) throw new Error(tParent.error.message);
    const tChild = createTask(
      tParent.value.graph,
      { id: "t_ch", title: "Tape trim", parent_id: "t_par" },
      ctx,
    );
    if (!tChild.ok) throw new Error(tChild.error.message);
    graph = tChild.value.graph;

    const { unmount: u3 } = renderDrawer({ graph, drawerStack: ["t_par"] });
    expect(
      screen.getByText(
        "Tasks with subtasks can't repeat. Move checklist steps into Description or create a separate routine.",
      ),
    ).toBeInTheDocument();
    u3();

    // 4. Incoming DEPENDS_ON ineligibility
    const tBlockedTarget = createTask(graph, { id: "t_dep_tgt", title: "Prep floor" }, ctx);
    if (!tBlockedTarget.ok) throw new Error(tBlockedTarget.error.message);
    const depIn = addDependency(tBlockedTarget.value.graph, "dl_1", "t_dep_tgt");
    if (!depIn.ok) throw new Error(depIn.error.message);
    graph = depIn.value.graph;

    const { unmount: u4 } = renderDrawer({ graph, drawerStack: ["t_dep_tgt"] });
    expect(
      screen.getByText(
        "Other items are waiting on this task to finish once, so it can't repeat. Create a separate routine instead.",
      ),
    ).toBeInTheDocument();
    u4();

    // 5. Fixed-calendar routine targeting Fridge: Scheduled Date helper, disabled Clear, Target Fixtures + Show on Map
    const tFixRec = createTask(
      graph,
      {
        id: "t_fix_rec",
        title: "Clean fridge coils",
        scheduled_date: "2026-04-15",
        recurrence: {
          mode: "fixed_calendar",
          interval: 1,
          unit: "month",
          day_of_month: 15,
          anchor_date: "2026-04-15",
        },
      },
      ctx,
    );
    if (!tFixRec.ok) throw new Error(tFixRec.error.message);
    const tgtEdge = addTargets(tFixRec.value.graph, "t_fix_rec", "fx_fridge");
    if (!tgtEdge.ok) throw new Error(tgtEdge.error.message);
    let historyGraph = tgtEdge.value.graph;

    const navigateToBlueprintMap = vi.fn();
    const { unmount: u5 } = renderDrawer({
      graph: historyGraph,
      drawerStack: ["t_fix_rec"],
      navigateToBlueprintMap,
    });
    expect(
      screen.getByText(
        "Shifts this cycle only. Doing it early? Use Mark done directly so it advances to the next cycle.",
      ),
    ).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Clear scheduled date" })).toBeDisabled();
    expect(
      screen.getByText("Active routines need a due date — Skip cycle or Pause instead."),
    ).toBeInTheDocument();
    expect(screen.getByRole("heading", { name: "Target Fixtures" })).toBeInTheDocument();
    expect(screen.getByText("Via fixture")).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Show on Map" }));
    expect(navigateToBlueprintMap).toHaveBeenCalledWith({
      floorId: "fp_1",
      focusId: "rg_fridge",
      closeInspect: true,
    });
    u5();

    // 6. Maintenance History stays visible after converting to one-time, with Edit note + Undo last cycle
    const c1 = completeRecurringOccurrence(
      historyGraph,
      "t_fix_rec",
      { today: TODAY, completed_on: "2026-04-09", note: "Vacuumed coils" },
      { now: "2026-04-09T10:00:00Z", nextId: () => "tl_occ_1" },
    );
    if (!c1.ok) throw new Error(c1.error.message);
    const s1 = skipRecurringOccurrence(
      c1.value.graph,
      "t_fix_rec",
      { today: TODAY, note: "Skipped spring cycle" },
      { now: "2026-04-10T10:00:00Z", nextId: () => "tl_occ_2" },
    );
    if (!s1.ok) throw new Error(s1.error.message);
    const conv = updateTask(s1.value.graph, "t_fix_rec", { recurrence: null }, ctx);
    if (!conv.ok) throw new Error(conv.error.message);
    historyGraph = conv.value.graph;

    const editRecurringOccurrenceNote = vi.fn().mockResolvedValue({ ok: true, output: {} });
    const undoLatestRecurringOccurrence = vi.fn().mockResolvedValue({ ok: true, output: {} });

    renderDrawer({
      graph: historyGraph,
      drawerStack: ["t_fix_rec"],
      editRecurringOccurrenceNote,
      undoLatestRecurringOccurrence,
    });

    const historySection = screen.getByRole("region", { name: "Maintenance History" });
    expect(within(historySection).getByText("Skipped")).toBeInTheDocument();
    expect(within(historySection).getByText("Done")).toBeInTheDocument();
    expect(within(historySection).getByText("Vacuumed coils")).toBeInTheDocument();
    expect(within(historySection).getAllByRole("button", { name: "Edit note" })).toHaveLength(2);
    expect(within(historySection).getAllByRole("button", { name: "Undo last cycle" })).toHaveLength(
      1,
    );

    // Edit note on the second (older) entry
    const editButtons = within(historySection).getAllByRole("button", { name: "Edit note" });
    const olderEditButton = editButtons[1];
    expect(olderEditButton).toBeDefined();
    if (olderEditButton === undefined) return;
    await user.click(olderEditButton);
    const editInput = within(historySection).getByLabelText("Edit occurrence note");
    await user.clear(editInput);
    await user.type(editInput, "Deep cleaned coils");
    await user.click(within(historySection).getByRole("button", { name: "Save note" }));
    expect(editRecurringOccurrenceNote).toHaveBeenCalledWith(
      "t_fix_rec",
      "tl_occ_1",
      "Deep cleaned coils",
    );

    // Undo last cycle on most recent entry
    await user.click(within(historySection).getByRole("button", { name: "Undo last cycle" }));
    expect(undoLatestRecurringOccurrence).toHaveBeenCalledWith("t_fix_rec");
  });

  it("Space, Fixture, and Bundle Detail: render Recurring Maintenance list with Show retired toggle, + Add Routine, and Bundle inline Mark done", async () => {
    const user = userEvent.setup();
    let seq = 0;
    const ctx = { now: NOW, nextId: () => `rc4_${++seq}` };
    let graph = createEmptyGraph();

    const sp = createSpace(graph, { id: "sp_kit", title: "Kitchen" }, ctx);
    if (!sp.ok) throw new Error(sp.error.message);
    graph = sp.value.graph;

    const fx = createFixture(
      graph,
      { id: "fx_fridge", title: "Fridge", space_id: "sp_kit", kind: "appliance" },
      ctx,
    );
    if (!fx.ok) throw new Error(fx.error.message);
    graph = fx.value.graph;

    const bd = createBundle(
      graph,
      { id: "bd_maint", title: "Seasonal Maintenance", kind: "work_window" },
      ctx,
    );
    if (!bd.ok) throw new Error(bd.error.message);
    graph = bd.value.graph;

    // Active routine targeting Fridge (inherited by Kitchen) and in Bundle
    const rActive = createTask(
      graph,
      {
        id: "tk_r_active",
        title: "Replace fridge filter",
        scheduled_date: "2026-04-12",
        ball_in_court: "external",
        follow_up_date: "2026-04-11",
        recurrence: { mode: "after_completion", interval: 3, unit: "month" },
      },
      ctx,
    );
    if (!rActive.ok) throw new Error(rActive.error.message);
    graph = rActive.value.graph;
    const tEdge = addTargets(graph, "tk_r_active", "fx_fridge");
    if (!tEdge.ok) throw new Error(tEdge.error.message);
    const bEdge = addInBundle(tEdge.value.graph, "tk_r_active", "bd_maint");
    if (!bEdge.ok) throw new Error(bEdge.error.message);
    graph = bEdge.value.graph;

    // Retired routine targeting Fridge
    const rRet = createTask(
      graph,
      {
        id: "tk_r_ret",
        title: "Old water softener salt",
        scheduled_date: "2026-03-01",
        recurrence: { mode: "after_completion", interval: 1, unit: "month" },
      },
      ctx,
    );
    if (!rRet.ok) throw new Error(rRet.error.message);
    const tRet = addTargets(rRet.value.graph, "tk_r_ret", "fx_fridge");
    if (!tRet.ok) throw new Error(tRet.error.message);
    const retStatus = transitionStatus(tRet.value.graph, "tk_r_ret", "canceled", ctx, TODAY);
    if (!retStatus.ok) throw new Error(retStatus.error.message);
    graph = retStatus.value.graph;

    const openCapture = vi.fn();
    const completeRecurringTask = vi.fn().mockResolvedValue({ ok: true, output: {} });

    // Space Detail: shows inherited Fridge routine, collapsible Show retired (1), and + Add Routine
    const { unmount: uSpace } = renderDrawer({
      graph,
      drawerStack: ["sp_kit"],
      openCapture,
    });
    const spaceMaint = screen.getByRole("region", { name: "Recurring Maintenance" });
    expect(within(spaceMaint).getByText("Replace fridge filter")).toBeInTheDocument();
    expect(within(spaceMaint).queryByText("Old water softener salt")).not.toBeInTheDocument();
    await user.click(within(spaceMaint).getByRole("button", { name: /Show retired \(1\)/i }));
    expect(within(spaceMaint).getByText("Old water softener salt")).toBeInTheDocument();
    await user.click(within(spaceMaint).getByRole("button", { name: /^Add Routine$/i }));
    expect(openCapture).toHaveBeenCalledWith(
      expect.objectContaining({
        initialEntityType: "task",
        spaceId: "sp_kit",
        initialRecurrence: expect.objectContaining({ mode: "after_completion" }),
      }),
    );
    uSpace();

    // Fixture Detail: shows targeting routine, Show retired (1), and + Add Routine with fixtureIds
    const { unmount: uFixture } = renderDrawer({
      graph,
      drawerStack: ["fx_fridge"],
      openCapture,
    });
    const fixtureMaint = screen.getByRole("region", { name: "Recurring Maintenance" });
    expect(within(fixtureMaint).getByText("Replace fridge filter")).toBeInTheDocument();
    await user.click(within(fixtureMaint).getByRole("button", { name: /^Add Routine$/i }));
    expect(openCapture).toHaveBeenLastCalledWith(
      expect.objectContaining({
        initialEntityType: "task",
        fixtureIds: ["fx_fridge"],
        initialRecurrence: expect.objectContaining({ mode: "after_completion" }),
      }),
    );
    uFixture();

    // Bundle Detail: shows waiting check-in cue, 1-tap Mark done, and + Add Routine with bundleId
    renderDrawer({
      graph,
      drawerStack: ["bd_maint"],
      openCapture,
      completeRecurringTask,
    });
    const bundleMaint = screen.getByRole("region", { name: "Recurring Maintenance" });
    expect(within(bundleMaint).getByText("Replace fridge filter")).toBeInTheDocument();
    expect(within(bundleMaint).getByText(/Waiting · Check-in Apr 11/i)).toBeInTheDocument();
    await user.click(
      within(bundleMaint).getByRole("button", { name: /Mark Replace fridge filter done/i }),
    );
    expect(completeRecurringTask).toHaveBeenCalledWith("tk_r_active");
    await user.click(within(bundleMaint).getByRole("button", { name: /^Add Routine$/i }));
    expect(openCapture).toHaveBeenLastCalledWith(
      expect.objectContaining({
        initialEntityType: "task",
        bundleId: "bd_maint",
        initialRecurrence: expect.objectContaining({ mode: "after_completion" }),
      }),
    );
  });

  it("places Maintenance History above relationships, omits Blocks / Unlocks, and renders compact Blocked By · None on recurring Task Detail", () => {
    const ctx = { now: NOW, nextId: () => "rec_det_1" };
    const taskRes = createTask(
      createEmptyGraph(),
      {
        id: "tk_rec_fold",
        title: "Replace Fridge Water Filter",
        scheduled_date: TODAY,
        recurrence: { mode: "after_completion", interval: 6, unit: "month" },
      },
      ctx,
    );
    if (!taskRes.ok) throw new Error(taskRes.error.message);
    const graph = {
      ...taskRes.value.graph,
      timeline: [
        {
          id: "tl_fold_1",
          entity_id: "tk_rec_fold",
          kind: "system" as const,
          created_at: NOW,
          event: {
            type: "occurrence_completed" as const,
            completed_on: "2026-01-10",
            previous_scheduled_date: "2026-01-10",
            next_scheduled_date: TODAY,
            note: "Flushed dispenser line",
          },
        },
      ],
    };

    renderDrawer({ graph, drawerStack: ["tk_rec_fold"] });

    const historyHeading = screen.getByRole("heading", { name: /Maintenance History/i });
    const blockedByHeading = screen.getByRole("heading", { name: "Blocked By · None" });
    expect(
      historyHeading.compareDocumentPosition(blockedByHeading) & Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();
    expect(screen.queryByRole("heading", { name: "Blocks / Unlocks" })).not.toBeInTheDocument();
  });
});

import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";
import {
  addAdvances,
  addDependency,
  addFulfills,
  addInBundle,
  addInSpace,
  createBundle,
  createDeliverable,
  createEmptyGraph,
  createGate,
  createSpace,
  createTask,
  transitionStatus,
} from "../../domain";
import { createMockAppContext } from "../../test/uiTestHelpers";
import { CasaOpsAppContext, type CasaOpsAppContextValue } from "../state/context";
import {
  RelationshipPicker,
  type RelationshipPickerMode,
  type RelationshipPickerProps,
} from "./RelationshipPicker";

const NOW = "2026-04-10T10:00:00Z";
const TODAY = "2026-04-10";

function buildPickerGraph() {
  let graph = createEmptyGraph();
  let seq = 0;
  const nextId = () => `aux_${++seq}`;

  // Space hierarchy: s_root -> s_child -> s_grandchild; plus s_other
  const sRoot = createSpace(graph, { title: "Ground Floor" }, { now: NOW, nextId: () => "s_root" });
  if (!sRoot.ok) throw new Error(sRoot.error.message);
  graph = sRoot.value.graph;

  const sChild = createSpace(
    graph,
    { title: "Kitchen", parent_id: "s_root" },
    { now: NOW, nextId: () => "s_child" },
  );
  if (!sChild.ok) throw new Error(sChild.error.message);
  graph = sChild.value.graph;

  const sGrand = createSpace(
    graph,
    { title: "Pantry", parent_id: "s_child" },
    { now: NOW, nextId: () => "s_grand" },
  );
  if (!sGrand.ok) throw new Error(sGrand.error.message);
  graph = sGrand.value.graph;

  const sOther = createSpace(graph, { title: "Garage" }, { now: NOW, nextId: () => "s_other" });
  if (!sOther.ok) throw new Error(sOther.error.message);
  graph = sOther.value.graph;

  // Gates: g_parent -> g_child; g_unlocked (unlocked); g_locked_other
  const gParent = createGate(
    graph,
    { title: "City Permit", ball_in_court: "me" },
    { now: NOW, nextId: () => "g_parent" },
  );
  if (!gParent.ok) throw new Error(gParent.error.message);
  graph = gParent.value.graph;

  const gChild = createGate(
    graph,
    { title: "Site Inspection", parent_id: "g_parent", ball_in_court: "external" },
    { now: NOW, nextId: () => "g_child" },
  );
  if (!gChild.ok) throw new Error(gChild.error.message);
  graph = gChild.value.graph;

  const gUnlocked = createGate(
    graph,
    { title: "HOA Signoff", ball_in_court: "me" },
    { now: NOW, nextId: () => "g_unlocked" },
  );
  if (!gUnlocked.ok) throw new Error(gUnlocked.error.message);
  graph = gUnlocked.value.graph;

  const unlockRes = transitionStatus(graph, "g_unlocked", "unlocked", { now: NOW, nextId }, TODAY);
  if (!unlockRes.ok) throw new Error(unlockRes.error.message);
  graph = unlockRes.value.graph;

  const gOther = createGate(
    graph,
    { title: "Utility Shutoff", ball_in_court: "none" },
    { now: NOW, nextId: () => "g_other" },
  );
  if (!gOther.ok) throw new Error(gOther.error.message);
  graph = gOther.value.graph;

  // Deliverables
  const d1 = createDeliverable(
    graph,
    { title: "Install Cabinets", priority: "P1" },
    { now: NOW, nextId: () => "d_1" },
  );
  if (!d1.ok) throw new Error(d1.error.message);
  graph = d1.value.graph;

  const d2 = createDeliverable(
    graph,
    { title: "Install Countertop", priority: "P2" },
    { now: NOW, nextId: () => "d_2" },
  );
  if (!d2.ok) throw new Error(d2.error.message);
  graph = d2.value.graph;

  // Tasks: t_a -> t_b (dependency), t_parent -> t_sub, t_discovery, t_outreach, t_diy, t_done
  const tA = createTask(
    graph,
    { title: "Prep walls", execution_type: "diy" },
    { now: NOW, nextId: () => "t_a" },
  );
  if (!tA.ok) throw new Error(tA.error.message);
  graph = tA.value.graph;

  const tB = createTask(
    graph,
    { title: "Hang upper boxes", execution_type: "vendor" },
    { now: NOW, nextId: () => "t_b" },
  );
  if (!tB.ok) throw new Error(tB.error.message);
  graph = tB.value.graph;

  const depBA = addDependency(graph, "t_b", "t_a");
  if (!depBA.ok) throw new Error(depBA.error.message);
  graph = depBA.value.graph;

  const tDiscovery = createTask(
    graph,
    { title: "Research cabinet hinges", execution_type: "discovery" },
    { now: NOW, nextId: () => "t_discovery" },
  );
  if (!tDiscovery.ok) throw new Error(tDiscovery.error.message);
  graph = tDiscovery.value.graph;

  const tOutreach = createTask(
    graph,
    { title: "Request installer quotes", execution_type: "outreach" },
    { now: NOW, nextId: () => "t_outreach" },
  );
  if (!tOutreach.ok) throw new Error(tOutreach.error.message);
  graph = tOutreach.value.graph;

  const tSub = createTask(
    graph,
    { title: "Level wall ledger", execution_type: "diy", parent_id: "t_a" },
    { now: NOW, nextId: () => "t_sub" },
  );
  if (!tSub.ok) throw new Error(tSub.error.message);
  graph = tSub.value.graph;

  const tDone = createTask(
    graph,
    { title: "Old demolition", execution_type: "diy" },
    { now: NOW, nextId: () => "t_done" },
  );
  if (!tDone.ok) throw new Error(tDone.error.message);
  graph = tDone.value.graph;

  const doneRes = transitionStatus(graph, "t_done", "done", { now: NOW, nextId }, TODAY);
  if (!doneRes.ok) throw new Error(doneRes.error.message);
  graph = doneRes.value.graph;

  // Fulfills, Advances, Spaces, Bundles
  const ful = addFulfills(graph, "t_b", "d_1");
  if (!ful.ok) throw new Error(ful.error.message);
  graph = ful.value.graph;

  const adv = addAdvances(graph, "t_a", "g_child");
  if (!adv.ok) throw new Error(adv.error.message);
  graph = adv.value.graph;

  const inSp = addInSpace(graph, "d_1", "s_child");
  if (!inSp.ok) throw new Error(inSp.error.message);
  graph = inSp.value.graph;

  const b1 = createBundle(
    graph,
    { title: "Cabinet Quote Pack", kind: "vendor_quote" },
    { now: NOW, nextId: () => "b_1" },
  );
  if (!b1.ok) throw new Error(b1.error.message);
  graph = b1.value.graph;

  const b2 = createBundle(
    graph,
    { title: "Hardware Order", kind: "purchase_batch" },
    { now: NOW, nextId: () => "b_2" },
  );
  if (!b2.ok) throw new Error(b2.error.message);
  graph = b2.value.graph;

  const inB = addInBundle(graph, "d_1", "b_1");
  if (!inB.ok) throw new Error(inB.error.message);
  graph = inB.value.graph;

  return graph;
}

function renderPicker(
  props: Partial<RelationshipPickerProps> & {
    readonly entityId: string;
    readonly mode: RelationshipPickerMode;
  },
  contextOverrides: Partial<CasaOpsAppContextValue> = {},
) {
  const onSelectCandidate = props.onSelectCandidate ?? vi.fn(async () => undefined);
  const onClose = props.onClose ?? vi.fn();
  const ctx = createMockAppContext({
    graph: buildPickerGraph(),
    today: TODAY,
    ...contextOverrides,
  });

  const rendered = render(
    <CasaOpsAppContext.Provider value={ctx}>
      <RelationshipPicker
        entityId={props.entityId}
        mode={props.mode}
        onSelectCandidate={onSelectCandidate}
        onConfirmCandidates={props.onConfirmCandidates}
        onLinkAsBlockedByInstead={props.onLinkAsBlockedByInstead}
        onClose={onClose}
      />
    </CasaOpsAppContext.Provider>,
  );

  return { ctx, onSelectCandidate, onClose, ...rendered };
}

describe("RelationshipPicker", () => {
  it("hides self_reference, marks already linked items, dims cycle candidates with direction hint, and expands loop explanation + hint_code on tap (AC-10)", async () => {
    const user = userEvent.setup();
    const { onSelectCandidate } = renderPicker({
      entityId: "t_a",
      mode: "blocked_by",
    });

    // Self reference ("Prep walls") must not appear in candidates
    expect(screen.queryByRole("button", { name: /prep walls/i })).not.toBeInTheDocument();

    // t_b already depends on t_a -> t_b waits on t_a!
    const cycleBtn = screen.getByRole("button", { name: /hang upper boxes/i });
    expect(cycleBtn).toHaveAttribute("aria-disabled", "true");
    expect(
      within(cycleBtn).getByText(/would create loop — waits on this item/i),
    ).toBeInTheDocument();

    // Tapping a dimmed candidate expands CycleErrorBanner without calling onSelectCandidate
    await user.click(cycleBtn);
    expect(onSelectCandidate).not.toHaveBeenCalled();
    const alert = screen.getByRole("alert");
    expect(
      within(alert).getByText(/can't add this link — it would create a circular wait\./i),
    ).toBeInTheDocument();
    expect(
      within(alert).getByText(/remove or reverse one of the existing links in this loop/i),
    ).toBeInTheDocument();

    // Selecting an allowed candidate stages locally and commits on Link 1 item
    await user.click(screen.getByRole("button", { name: /utility shutoff/i }));
    expect(onSelectCandidate).not.toHaveBeenCalled();
    await user.click(screen.getByRole("button", { name: /^Link 1 item$/i }));
    await waitFor(() => {
      expect(onSelectCandidate).toHaveBeenCalledWith("g_other");
    });
  });

  it("orients direction_hint accurately in blocks_unlocks and pushes modes", () => {
    // In blocks_unlocks for t_b, t_a already blocks t_b -> "Would create loop — already blocks this item"
    const { unmount } = renderPicker({
      entityId: "t_b",
      mode: "blocks_unlocks",
    });
    const prepBtn = screen.getByRole("button", { name: /prep walls/i });
    expect(prepBtn).toHaveAttribute("aria-disabled", "true");
    expect(
      within(prepBtn).getByText(/would create loop — already blocks this item/i),
    ).toBeInTheDocument();
    unmount();

    // In pushes for t_b, if t_b depends_on g_other, pushing g_other would loop and g_other already blocks t_b
    let pushesGraph = buildPickerGraph();
    const dep = addDependency(pushesGraph, "t_b", "g_other");
    if (!dep.ok) throw new Error(dep.error.message);
    pushesGraph = dep.value.graph;

    renderPicker({ entityId: "t_b", mode: "pushes" }, { graph: pushesGraph });
    const gateBtn = screen.getByRole("button", { name: /utility shutoff/i });
    expect(gateBtn).toHaveAttribute("aria-disabled", "true");
    expect(
      within(gateBtn).getByText(/would create loop — already blocks this item/i),
    ).toBeInTheDocument();
  });

  it("uniformly calls checkCandidateEdge on Space, Gate, and Task Part of pickers: marks Current parent, dims descendants, allows None (Top-level), and dims discovery parents for Tasks (AC-10)", async () => {
    const user = userEvent.setup();

    // 1. Space Part of: s_child has parent s_root and descendant s_grand
    const { onSelectCandidate: onSelectSpace, unmount: unmountSpace } = renderPicker({
      entityId: "s_child",
      mode: "parent_of",
    });

    expect(screen.queryByRole("button", { name: /^kitchen/i })).not.toBeInTheDocument();

    const currentParentBtn = screen.getByRole("button", { name: /ground floor/i });
    expect(currentParentBtn).toHaveAttribute("aria-disabled", "true");
    expect(within(currentParentBtn).getByText(/current parent/i)).toBeInTheDocument();

    // Descendant s_grand is dimmed as FOREST_CYCLE (already under this item)
    const descendantBtn = screen.getByRole("button", { name: /pantry/i });
    expect(descendantBtn).toHaveAttribute("aria-disabled", "true");
    expect(
      within(descendantBtn).getByText(/would create loop — already under this item/i),
    ).toBeInTheDocument();
    await user.click(descendantBtn);
    expect(onSelectSpace).not.toHaveBeenCalled();
    expect(
      within(screen.getByRole("note")).getByText(/cannot move under this item/i),
    ).toBeInTheDocument();

    // Valid move target (Garage) works
    await user.click(screen.getByRole("button", { name: /garage/i }));
    expect(onSelectSpace).toHaveBeenCalledWith("s_other");

    // None (Top-level) passes null
    await user.click(screen.getByRole("button", { name: /none \(top-level\)/i }));
    expect(onSelectSpace).toHaveBeenCalledWith(null);
    unmountSpace();

    // 2. Gate Part of: g_parent has descendant g_child and unlocked g_unlocked
    const { unmount: unmountGate } = renderPicker({
      entityId: "g_parent",
      mode: "parent_of",
    });
    const childGateBtn = screen.getByRole("button", { name: /site inspection/i });
    expect(childGateBtn).toHaveAttribute("aria-disabled", "true");
    const unlockedGateBtn = screen.getByRole("button", { name: /hoa signoff/i });
    expect(unlockedGateBtn).toHaveAttribute("aria-disabled", "true");
    unmountGate();

    // 3. Task Part of: dims discovery task as parent with inline explanation
    const { onSelectCandidate: onSelectTask } = renderPicker({
      entityId: "t_b",
      mode: "parent_of",
    });
    const discoveryParentBtn = screen.getByRole("button", { name: /research cabinet hinges/i });
    expect(discoveryParentBtn).toHaveAttribute("aria-disabled", "true");
    await user.click(discoveryParentBtn);
    expect(onSelectTask).not.toHaveBeenCalled();
    expect(
      screen.getByText(/research tasks expand into follow-up work instead of subtasks/i),
    ).toBeInTheDocument();
  });

  it("shows discovery/outreach anti-pattern advisory with 1-tap Link as Blocked By instead vs Keep as delivery step in work_to_deliver and delivers modes (AC-10)", async () => {
    const user = userEvent.setup();
    const onSelectCandidate = vi.fn(async () => undefined);
    const onLinkAsBlockedByInstead = vi.fn(async () => undefined);

    // Deliverable -> Work to Deliver This picking an outreach task
    const { unmount } = renderPicker({
      entityId: "d_1",
      mode: "work_to_deliver",
      onSelectCandidate,
      onLinkAsBlockedByInstead,
    });

    await user.click(screen.getByRole("button", { name: /request installer quotes/i }));
    expect(onSelectCandidate).not.toHaveBeenCalled();
    expect(
      screen.getByText(/research and quote outreach usually run before a deliverable/i),
    ).toBeInTheDocument();

    // 1-tap Link as Blocked By instead stages the override (no mutation until confirmed)
    await user.click(screen.getByRole("button", { name: /link as blocked by instead/i }));
    expect(onLinkAsBlockedByInstead).not.toHaveBeenCalled();

    // Keep as delivery step stages the second task alongside the override
    await user.click(screen.getByRole("button", { name: /research cabinet hinges/i }));
    await user.click(screen.getByRole("button", { name: /keep as delivery step/i }));
    expect(onSelectCandidate).not.toHaveBeenCalled();

    // Confirming via Link 2 items commits both staged edges
    await user.click(screen.getByRole("button", { name: /^Link 2 items$/i }));
    await waitFor(() => {
      expect(onLinkAsBlockedByInstead).toHaveBeenCalledWith("d_1", "t_outreach");
      expect(onSelectCandidate).toHaveBeenCalledWith("t_discovery");
    });
    unmount();

    // Task (discovery) -> Delivers: allowed deliverable triggers advisory with Link as Blocked By instead
    const onSelect2 = vi.fn(async () => undefined);
    const onBlockedBy2 = vi.fn(async () => undefined);
    const { unmount: unmountDelivers } = renderPicker({
      entityId: "t_discovery",
      mode: "delivers",
      onSelectCandidate: onSelect2,
      onLinkAsBlockedByInstead: onBlockedBy2,
    });

    await user.click(screen.getByRole("button", { name: /install countertop/i }));
    await user.click(screen.getByRole("button", { name: /link as blocked by instead/i }));
    await user.click(screen.getByRole("button", { name: /^Link 1 item$/i }));
    await waitFor(() => {
      expect(onBlockedBy2).toHaveBeenCalledWith("d_2", "t_discovery");
    });
    unmountDelivers();

    // When d_2 already depends_on t_discovery, checkCandidateEdge proactively dims Install Countertop with hint_code guidance
    let existingDepGraph = buildPickerGraph();
    const dep = addDependency(existingDepGraph, "d_2", "t_discovery");
    if (!dep.ok) throw new Error(dep.error.message);
    existingDepGraph = dep.value.graph;

    renderPicker(
      {
        entityId: "t_discovery",
        mode: "delivers",
        onSelectCandidate: onSelect2,
        onLinkAsBlockedByInstead: onBlockedBy2,
      },
      { graph: existingDepGraph },
    );

    const dimmedDeliv = screen.getByRole("button", { name: /install countertop/i });
    expect(dimmedDeliv).toHaveAttribute("aria-disabled", "true");
    await user.click(dimmedDeliv);
    const alert = screen.getByRole("alert");
    expect(
      within(alert).getByText(/blocks install countertop, which holds back/i),
    ).toBeInTheDocument();
    expect(
      within(alert).getByText(/keep research or quoting as a prerequisite for the deliverable/i),
    ).toBeInTheDocument();
  });

  it("prioritizes locked gates in pushes mode, excludes Gates in bundle_members mode, and supports search & Escape close", async () => {
    const user = userEvent.setup();
    const onClose = vi.fn();

    const { unmount } = renderPicker({
      entityId: "t_b",
      mode: "pushes",
      onClose,
    });

    // Locked gates appear before unlocked gates
    const candidateButtons = screen
      .getAllByRole("button")
      .filter((btn) =>
        /city permit|site inspection|utility shutoff|hoa signoff/i.test(btn.textContent ?? ""),
      );
    expect(candidateButtons.length).toBeGreaterThanOrEqual(4);
    const lastGate = candidateButtons[candidateButtons.length - 1];
    expect(lastGate?.textContent).toMatch(/hoa signoff/i);

    // Search filters list
    const searchInput = screen.getByRole("searchbox");
    await user.type(searchInput, "Utility");
    expect(screen.getByRole("button", { name: /utility shutoff/i })).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /city permit/i })).not.toBeInTheDocument();

    // Escape closes picker
    fireEvent.keyDown(searchInput, { key: "Escape" });
    expect(onClose).toHaveBeenCalledTimes(1);
    unmount();

    // bundle_members strictly excludes Gates and marks already-linked members as Linked
    renderPicker({
      entityId: "b_1",
      mode: "bundle_members",
    });
    expect(screen.queryByRole("button", { name: /city permit/i })).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /utility shutoff/i })).not.toBeInTheDocument();

    const linkedDeliv = screen.getByRole("button", { name: /install cabinets/i });
    expect(linkedDeliv).toHaveAttribute("aria-disabled", "true");
    expect(within(linkedDeliv).getByText(/linked/i)).toBeInTheDocument();

    expect(screen.getByRole("button", { name: /install countertop/i })).not.toHaveAttribute(
      "aria-disabled",
      "true",
    );
  });

  it("renders indented space hierarchy in in_space mode and reminder copy in in_bundle and actions_pushing_gate modes", async () => {
    const user = userEvent.setup();
    const { onSelectCandidate, unmount } = renderPicker({
      entityId: "d_1",
      mode: "in_space",
    });

    // Kitchen is already linked to d_1
    const kitchenBtn = screen.getByRole("button", { name: /kitchen/i });
    expect(kitchenBtn).toHaveAttribute("aria-disabled", "true");
    expect(within(kitchenBtn).getByText(/linked/i)).toBeInTheDocument();

    // Garage can be staged and committed via Link 1 item
    await user.click(screen.getByRole("button", { name: /garage/i }));
    expect(onSelectCandidate).not.toHaveBeenCalled();
    await user.click(screen.getByRole("button", { name: /^Link 1 item$/i }));
    await waitFor(() => {
      expect(onSelectCandidate).toHaveBeenCalledWith("s_other");
    });
    unmount();

    // in_bundle shows calm reminder
    const { unmount: unmountBundle } = renderPicker({
      entityId: "d_1",
      mode: "in_bundle",
    });
    expect(
      screen.getByText(/bundles group related items without blocking them/i),
    ).toBeInTheDocument();
    unmountBundle();

    // actions_pushing_gate shows helper note
    renderPicker({
      entityId: "g_child",
      mode: "actions_pushing_gate",
    });
    expect(
      screen.getByText(/advancing actions stay unblocked while this gate is locked/i),
    ).toBeInTheDocument();
  });

  it("intercepts onPointerDown with preventDefault on candidate buttons to prevent mobile virtual keyboard blur", () => {
    renderPicker({
      entityId: "d_2",
      mode: "blocked_by",
    });

    const candidateBtn = screen.getByRole("button", { name: /city permit/i });
    const pointerDownEvent = new MouseEvent("pointerdown", { cancelable: true, bubbles: true });
    candidateBtn.dispatchEvent(pointerDownEvent);

    expect(pointerDownEvent.defaultPrevented).toBe(true);
  });

  it("stages the first allowed candidate when Enter is pressed in the search input and commits on Link 1 item", async () => {
    const user = userEvent.setup();
    const { onSelectCandidate } = renderPicker({
      entityId: "d_2",
      mode: "blocked_by",
    });

    const searchInput = screen.getByRole("searchbox");
    fireEvent.change(searchInput, { target: { value: "City" } });
    fireEvent.keyDown(searchInput, { key: "Enter" });

    expect(onSelectCandidate).not.toHaveBeenCalled();
    expect(screen.getByRole("button", { name: /city permit/i })).toHaveAttribute(
      "aria-pressed",
      "true",
    );

    await user.click(screen.getByRole("button", { name: /^Link 1 item$/i }));
    await waitFor(() => {
      expect(onSelectCandidate).toHaveBeenCalledWith("g_parent");
    });
  });

  it("renders an explicit action badge (+ Link) on allowed candidate rows", () => {
    renderPicker({
      entityId: "d_2",
      mode: "blocked_by",
    });

    const candidateBtn = screen.getByRole("button", { name: /city permit/i });
    expect(within(candidateBtn).getByText(/\+ Link/i)).toBeInTheDocument();
  });

  it("does not select candidate on Enter when IME is actively composing", () => {
    const { onSelectCandidate } = renderPicker({
      entityId: "d_2",
      mode: "blocked_by",
    });

    const searchInput = screen.getByRole("searchbox");
    fireEvent.change(searchInput, { target: { value: "City" } });
    fireEvent.keyDown(searchInput, { key: "Enter", isComposing: true });

    expect(onSelectCandidate).not.toHaveBeenCalled();
  });

  it("allows dismissing global errorNotice via dismiss button", async () => {
    const user = userEvent.setup();
    const dismissErrorNotice = vi.fn();
    renderPicker(
      {
        entityId: "d_2",
        mode: "blocked_by",
      },
      {
        errorNotice: "Database version conflict in storage",
        dismissErrorNotice,
      },
    );

    expect(screen.getByRole("alert")).toHaveTextContent(/database version conflict/i);
    const dismissBtn = screen.getByRole("button", { name: /dismiss error/i });
    await user.click(dismissBtn);
    expect(dismissErrorNotice).toHaveBeenCalledTimes(1);
  });

  it("surfaces and dismisses local error when committing staged selection fails", async () => {
    const user = userEvent.setup();
    renderPicker({
      entityId: "d_2",
      mode: "blocked_by",
      onSelectCandidate: vi.fn(async () => {
        throw new Error("IndexedDB quota exceeded");
      }),
    });

    const candidateBtn = screen.getByRole("button", { name: /city permit/i });
    await user.click(candidateBtn);
    await user.click(screen.getByRole("button", { name: /^Link 1 item$/i }));

    expect(screen.getByRole("alert")).toHaveTextContent(/quota exceeded/i);

    // Dismissing local error clears alert
    await user.click(screen.getByRole("button", { name: /dismiss error/i }));
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
  });

  it("stages multiple candidates in blocked_by mode with live blocking impact preview, guards dirty close, and commits atomically on Link N items", async () => {
    const user = userEvent.setup();
    const onConfirmCandidates = vi.fn(async () => true);
    const onSelectCandidate = vi.fn(async () => true);
    const onClose = vi.fn();

    renderPicker({
      entityId: "d_2",
      mode: "blocked_by",
      onSelectCandidate,
      onConfirmCandidates,
      onClose,
    });

    // Renders as Layer 5 modal dialog
    const dialog = screen.getByRole("dialog", { name: /link prerequisite/i });
    expect(dialog).toHaveAttribute("aria-modal", "true");

    // Primary button disabled when 0 staged
    expect(within(dialog).getByRole("button", { name: /^Link items$/i })).toBeDisabled();

    // Tapping candidates stages them without mutating yet
    const permitBtn = within(dialog).getByRole("button", { name: /city permit/i });
    const shutoffBtn = within(dialog).getByRole("button", { name: /utility shutoff/i });
    await user.click(permitBtn);
    await user.click(shutoffBtn);

    expect(permitBtn).toHaveAttribute("aria-pressed", "true");
    expect(shutoffBtn).toHaveAttribute("aria-pressed", "true");
    expect(onConfirmCandidates).not.toHaveBeenCalled();
    expect(onSelectCandidate).not.toHaveBeenCalled();

    // Blocking impact preview surfaces before confirming
    expect(within(dialog).getByText(/Will block 1 item/i)).toBeInTheDocument();

    // Escape when dirty prompts "Link 2 items?" / "Discard"
    fireEvent.keyDown(window, { key: "Escape" });
    expect(onClose).not.toHaveBeenCalled();
    const prompt = screen.getByRole("alertdialog", { name: /unsaved selections/i });
    expect(within(prompt).getByText(/Link 2 items\?/i)).toBeInTheDocument();

    // Keep selecting returns to picker, then clicking footer Link 2 items commits once
    await user.click(within(prompt).getByRole("button", { name: /keep selecting/i }));
    await user.click(within(dialog).getByRole("button", { name: /^Link 2 items$/i }));

    await waitFor(() => {
      expect(onConfirmCandidates).toHaveBeenCalledTimes(1);
    });
    expect(onConfirmCandidates).toHaveBeenCalledWith({
      candidateIds: ["g_parent", "g_other"],
      blockedByOverrides: [],
    });
  });

  it("prioritizes specific provider errorNotice over generic localError when commit returns false", async () => {
    const user = userEvent.setup();
    renderPicker(
      {
        entityId: "d_2",
        mode: "blocked_by",
        onConfirmCandidates: vi.fn(async () => false),
      },
      {
        errorNotice: "Cannot create dependency cycle: City Permit waits on Install Countertop.",
      },
    );

    const dialog = screen.getByRole("dialog", { name: /link prerequisite/i });
    await user.click(within(dialog).getByRole("button", { name: /city permit/i }));
    await user.click(within(dialog).getByRole("button", { name: /^Link 1 item$/i }));

    expect(screen.getByRole("alert")).toHaveTextContent(
      /Cannot create dependency cycle: City Permit waits on Install Countertop\./i,
    );
  });
});

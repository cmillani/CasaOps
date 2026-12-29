import { fireEvent, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";
import {
  addDependency,
  type CasaOpsGraph,
  checkCandidateEdge,
  createDeliverable,
  createEmptyGraph,
  createGate,
  createSpace,
  createTask,
  transitionStatus,
} from "../../domain";
import { CycleErrorBanner } from "./CycleErrorBanner";
import {
  type PrecedenceCandidateOption,
  PrecedenceCandidatePicker,
} from "./PrecedenceCandidatePicker";

const NOW = "2026-05-01T10:00:00Z";
const TODAY = "2026-05-01";

function buildPickerTestGraph(): CasaOpsGraph {
  let graph = createEmptyGraph();
  let seq = 0;
  const nextId = () => `pt_${++seq}`;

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

  const gPermit = createGate(
    graph,
    { title: "City Permit", ball_in_court: "me" },
    { now: NOW, nextId: () => "g_permit" },
  );
  if (!gPermit.ok) throw new Error(gPermit.error.message);
  graph = gPermit.value.graph;

  const dShower = createDeliverable(
    graph,
    { title: "Shower Enclosure", priority: "P1" },
    { now: NOW, nextId: () => "d_shower" },
  );
  if (!dShower.ok) throw new Error(dShower.error.message);
  graph = dShower.value.graph;

  const dDone = createDeliverable(
    graph,
    { title: "Demolition Complete", priority: "P2" },
    { now: NOW, nextId: () => "d_done" },
  );
  if (!dDone.ok) throw new Error(dDone.error.message);
  graph = dDone.value.graph;

  const doneRes = transitionStatus(graph, "d_done", "done", { now: NOW, nextId }, TODAY);
  if (!doneRes.ok) throw new Error(doneRes.error.message);
  graph = doneRes.value.graph;

  const tQuotes = createTask(
    graph,
    { title: "Request Glazing Quotes", execution_type: "outreach" },
    { now: NOW, nextId: () => "t_quotes" },
  );
  if (!tQuotes.ok) throw new Error(tQuotes.error.message);
  graph = tQuotes.value.graph;

  const tInstall = createTask(
    graph,
    { title: "Install Glass Panel", execution_type: "vendor" },
    { now: NOW, nextId: () => "t_install" },
  );
  if (!tInstall.ok) throw new Error(tInstall.error.message);
  graph = tInstall.value.graph;

  const tPrep = createTask(
    graph,
    { title: "Seal Waterproof Membrane", execution_type: "diy" },
    { now: NOW, nextId: () => "t_prep" },
  );
  if (!tPrep.ok) throw new Error(tPrep.error.message);
  graph = tPrep.value.graph;

  // d_shower depends_on t_quotes
  const dep1 = addDependency(graph, "d_shower", "t_quotes");
  if (!dep1.ok) throw new Error(dep1.error.message);
  graph = dep1.value.graph;

  // t_install depends_on t_prep
  const dep2 = addDependency(graph, "t_install", "t_prep");
  if (!dep2.ok) throw new Error(dep2.error.message);
  graph = dep2.value.graph;

  return graph;
}

describe("CycleErrorBanner", () => {
  it("renders accessible alert with headline, closed-loop inherited_blocking step chain, labelOverrides, and modeling tip", () => {
    const graph = buildPickerTestGraph();
    const check = checkCandidateEdge(graph, {
      type: "fulfills",
      task_id: "t_quotes",
      deliverable_id: "d_shower",
    });

    expect(check.allowed).toBe(false);
    if (check.allowed || check.cycle === undefined) return;

    render(
      <CycleErrorBanner
        cycle={check.cycle}
        graph={graph}
        labelOverrides={{ t_quotes: "This new quote task" }}
        compact
      />,
    );

    const alert = screen.getByRole("alert");
    expect(
      within(alert).getByText("Can't add this link — it would create a circular wait."),
    ).toBeInTheDocument();
    expect(within(alert).getAllByText("This new quote task")).toHaveLength(2);
    expect(
      within(alert).getByText("blocks Shower Enclosure, which holds back"),
    ).toBeInTheDocument();
    const stepItem = within(alert).getByRole("listitem");
    expect(stepItem.textContent).toBe(
      "This new quote task → blocks Shower Enclosure, which holds back → This new quote task",
    );
    expect(
      within(alert).getByText(
        "Tip: Keep research or quoting as a prerequisite for the deliverable (Prerequisite for / listed under the deliverable's Blocked By), not as a delivery step (Delivers).",
      ),
    ).toBeInTheDocument();
  });
});

describe("PrecedenceCandidatePicker", () => {
  it("renders direction-accurate subtitles on Blocked By, omits self_reference, and toggles CycleErrorBanner on dimmed click/Enter/Space without selecting", async () => {
    const user = userEvent.setup();
    const graph = buildPickerTestGraph();
    const onToggleOption = vi.fn();
    const onClose = vi.fn();

    // Subject is t_prep ("Seal Waterproof Membrane"), picking "Blocked By" prerequisites:
    // depends_on(from: t_prep, to: candidate)
    const options: readonly PrecedenceCandidateOption[] = [
      {
        id: "t_prep",
        entityType: "task",
        title: "Seal Waterproof Membrane",
        statusLabel: "Task · To Do",
        check: checkCandidateEdge(graph, {
          type: "depends_on",
          from_id: "t_prep",
          to_id: "t_prep",
        }),
        isSelected: false,
      },
      {
        id: "t_install",
        entityType: "task",
        title: "Install Glass Panel",
        statusLabel: "Task · Vendor",
        check: checkCandidateEdge(graph, {
          type: "depends_on",
          from_id: "t_prep",
          to_id: "t_install",
        }),
        isSelected: false,
      },
      {
        id: "g_permit",
        entityType: "gate",
        title: "City Permit",
        statusLabel: "Gate · Locked",
        check: checkCandidateEdge(graph, {
          type: "depends_on",
          from_id: "t_prep",
          to_id: "g_permit",
        }),
        isSelected: false,
      },
    ];

    render(
      <PrecedenceCandidatePicker
        title="Blocked By"
        graph={graph}
        options={options}
        multiSelect
        helperNote="Select items that must finish first."
        onToggleOption={onToggleOption}
        onClose={onClose}
      />,
    );

    const dialog = screen.getByRole("dialog", { name: "Blocked By" });
    expect(dialog).toHaveAttribute("aria-modal", "true");
    expect(screen.getByText("Select items that must finish first.")).toBeInTheDocument();

    // SELF_REFERENCE omitted
    expect(
      screen.queryByRole("button", { name: /seal waterproof membrane/i }),
    ).not.toBeInTheDocument();

    // Dimmed candidate shows exact precedence_pair-derived subtitle (NOT inverted!)
    const dimmedBtn = screen.getByRole("button", { name: /install glass panel/i });
    expect(dimmedBtn).toHaveAttribute("aria-disabled", "true");
    expect(dimmedBtn).toHaveAttribute("aria-expanded", "false");
    expect(
      within(dimmedBtn).getByText("Would create loop — waits on this item"),
    ).toBeInTheDocument();

    // Click dimmed option expands CycleErrorBanner and NEVER calls onToggleOption
    await user.click(dimmedBtn);
    expect(onToggleOption).not.toHaveBeenCalled();
    expect(dimmedBtn).toHaveAttribute("aria-expanded", "true");
    const alert = screen.getByRole("alert");
    expect(
      within(alert).getByText("Can't add this link — it would create a circular wait."),
    ).toBeInTheDocument();

    // Pressing Enter collapses it without calling onToggleOption
    dimmedBtn.focus();
    await user.keyboard("{Enter}");
    expect(onToggleOption).not.toHaveBeenCalled();
    expect(dimmedBtn).toHaveAttribute("aria-expanded", "false");
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();

    // Pressing Space expands it again without calling onToggleOption
    await user.keyboard(" ");
    expect(onToggleOption).not.toHaveBeenCalled();
    expect(dimmedBtn).toHaveAttribute("aria-expanded", "true");
    expect(screen.getByRole("alert")).toBeInTheDocument();

    // Clicking allowed option stages it locally without invoking onToggleOption until confirmed
    const allowedBtn = screen.getByRole("button", { name: /city permit/i });
    expect(allowedBtn).not.toHaveAttribute("aria-disabled");
    await user.click(allowedBtn);
    expect(allowedBtn).toHaveAttribute("aria-pressed", "true");
    expect(onToggleOption).not.toHaveBeenCalled();

    // Confirming via Link 1 item commits the staged selection
    await user.click(screen.getByRole("button", { name: /^Link 1 item$/i }));
    expect(onToggleOption).toHaveBeenCalledWith("g_permit");
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it("collapses resolved items under 'Show already completed items (N)' and explains CONTAINMENT_INCONSISTENCY on tap", async () => {
    const user = userEvent.setup();
    const graph = buildPickerTestGraph();
    const onToggleOption = vi.fn();
    const onClose = vi.fn();

    const options: readonly PrecedenceCandidateOption[] = [
      {
        id: "d_shower",
        entityType: "deliverable",
        title: "Shower Enclosure",
        statusLabel: "Deliverable · Planned",
        isResolved: false,
        check: checkCandidateEdge(graph, {
          type: "fulfills",
          task_id: "t_prep",
          deliverable_id: "d_shower",
        }),
        isSelected: true,
      },
      {
        id: "d_done",
        entityType: "deliverable",
        title: "Demolition Complete",
        statusLabel: "Deliverable · Done",
        isResolved: true,
        check: checkCandidateEdge(graph, {
          type: "fulfills",
          task_id: "t_prep",
          deliverable_id: "d_done",
        }),
        isSelected: false,
      },
    ];

    render(
      <PrecedenceCandidatePicker
        title="Delivers"
        graph={graph}
        options={options}
        onToggleOption={onToggleOption}
        onClose={onClose}
      />,
    );

    // Active option is visible and marked selected
    const activeBtn = screen.getByRole("button", { name: /shower enclosure/i });
    expect(activeBtn).toHaveAttribute("aria-pressed", "true");

    // Resolved option is initially collapsed under toggle button
    expect(screen.queryByRole("button", { name: /demolition complete/i })).not.toBeInTheDocument();
    const toggleBtn = screen.getByRole("button", {
      name: /show already completed items \(1\)/i,
    });
    expect(toggleBtn).toHaveAttribute("aria-expanded", "false");

    await user.click(toggleBtn);
    expect(toggleBtn).toHaveAttribute("aria-expanded", "true");

    const doneBtn = screen.getByRole("button", { name: /demolition complete/i });
    expect(doneBtn).toHaveAttribute("aria-disabled", "true");
    expect(
      within(doneBtn).getByText("Already completed — reopen first to attach new work"),
    ).toBeInTheDocument();

    await user.click(doneBtn);
    expect(onToggleOption).not.toHaveBeenCalled();
    expect(screen.getByRole("note")).toHaveTextContent(/reopen it first/i);
  });

  it("supports parentOfRole directionality, isParentPicker duplicate label, search filtering, and layer-scoped Escape", async () => {
    const user = userEvent.setup();
    const graph = buildPickerTestGraph();
    const onToggleOption = vi.fn();
    const onClose = vi.fn();
    const parentKeyDown = vi.fn();

    const options: readonly PrecedenceCandidateOption[] = [
      {
        id: "s_root",
        entityType: "space",
        title: "Ground Floor",
        statusLabel: "Space",
        depth: 0,
        check: checkCandidateEdge(graph, {
          type: "parent_of",
          child_id: "s_child",
          parent_id: "s_root",
        }),
        isSelected: false,
      },
      {
        id: "s_child",
        entityType: "space",
        title: "Kitchen",
        statusLabel: "Space",
        depth: 1,
        check: checkCandidateEdge(graph, {
          type: "parent_of",
          child_id: "s_root",
          parent_id: "s_child",
        }),
        isSelected: false,
      },
    ];

    render(
      <div role="dialog" aria-label="Parent drawer" onKeyDown={parentKeyDown}>
        <PrecedenceCandidatePicker
          title="Choose Parent Space"
          graph={graph}
          options={options}
          parentOfRole="parent"
          isParentPicker
          onToggleOption={onToggleOption}
          onClose={onClose}
        />
      </div>,
    );

    // Current parent label preserved
    const currentParentBtn = screen.getByRole("button", { name: /ground floor/i });
    expect(currentParentBtn).toHaveAttribute("aria-disabled", "true");
    expect(within(currentParentBtn).getByText("Current parent")).toBeInTheDocument();

    // Forest cycle subtitle for picking parent
    const forestBtn = screen.getByRole("button", { name: /kitchen/i });
    expect(forestBtn).toHaveAttribute("aria-disabled", "true");
    expect(
      within(forestBtn).getByText("Would create loop — already under this item"),
    ).toBeInTheDocument();

    // Search filters list
    const searchInput = screen.getByRole("searchbox", { name: /filter candidates/i });
    await user.type(searchInput, "NoSuchItem");
    expect(screen.getByText("No matching items found.")).toBeInTheDocument();

    // Escape stops propagation so Layer 4 behind does not receive it
    parentKeyDown.mockClear();
    fireEvent.keyDown(searchInput, { key: "Escape" });
    expect(onClose).toHaveBeenCalledTimes(1);
    expect(parentKeyDown).not.toHaveBeenCalled();
  });

  it("traps Tab/Shift+Tab focus inside dialog, closes on backdrop click, and renders parentOfRole='child' subtitle", async () => {
    const user = userEvent.setup();
    const graph = buildPickerTestGraph();
    const onClose = vi.fn();

    const options: readonly PrecedenceCandidateOption[] = [
      {
        id: "s_root",
        entityType: "space",
        title: "Ground Floor",
        statusLabel: "Space",
        badgeText: "Root",
        check: checkCandidateEdge(graph, {
          type: "parent_of",
          child_id: "s_root",
          parent_id: "s_child",
        }),
        isSelected: false,
      },
    ];

    const { container } = render(
      <PrecedenceCandidatePicker
        title="Attach Sub-Space"
        graph={graph}
        options={options}
        parentOfRole="child"
        onToggleOption={vi.fn()}
        onClose={onClose}
      />,
    );

    const childCycleBtn = screen.getByRole("button", { name: /ground floor/i });
    expect(
      within(childCycleBtn).getByText("Would create loop — already contains this item"),
    ).toBeInTheDocument();
    expect(within(childCycleBtn).getByText("Root")).toBeInTheDocument();

    // Tab wrap from last focusable to first focusable (Close button)
    const closeBtn = screen.getByRole("button", { name: "Close picker" });
    childCycleBtn.focus();
    fireEvent.keyDown(childCycleBtn, { key: "Tab" });
    expect(document.activeElement).toBe(closeBtn);

    // Shift+Tab wrap from first focusable to last focusable
    fireEvent.keyDown(closeBtn, { key: "Tab", shiftKey: true });
    expect(document.activeElement).toBe(childCycleBtn);

    // Clicking backdrop scrim closes picker
    const scrim = container.querySelector('button[aria-hidden="true"]');
    expect(scrim).not.toBeNull();
    if (scrim !== null) {
      await user.click(scrim);
    }
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it("traps Tab/Shift+Tab and blocks underlying window Escape listener even when focus is on document.body", () => {
    const graph = buildPickerTestGraph();
    const onClose = vi.fn();
    const underlyingWindowKeyDown = vi.fn();
    window.addEventListener("keydown", underlyingWindowKeyDown);

    try {
      const options: readonly PrecedenceCandidateOption[] = [
        {
          id: "g_permit",
          entityType: "gate",
          title: "City Permit",
          statusLabel: "Gate · Locked",
          check: checkCandidateEdge(graph, {
            type: "depends_on",
            from_id: "t_prep",
            to_id: "g_permit",
          }),
          isSelected: false,
        },
      ];

      render(
        <PrecedenceCandidatePicker
          title="Blocked By"
          graph={graph}
          options={options}
          onToggleOption={vi.fn()}
          onClose={onClose}
        />,
      );

      const dialog = screen.getByRole("dialog", { name: "Blocked By" });
      expect(dialog).toHaveAttribute("tabindex", "-1");

      const closeBtn = screen.getByRole("button", { name: "Close picker" });
      const optionBtn = screen.getByRole("button", { name: /city permit/i });

      // Simulate focus falling onto document.body (e.g., clicking non-focusable text)
      (document.activeElement as HTMLElement | null)?.blur();
      expect(document.activeElement).toBe(document.body);

      // Tab moves focus into first focusable element inside picker
      fireEvent.keyDown(document.body, { key: "Tab" });
      expect(document.activeElement).toBe(closeBtn);

      // Shift+Tab from document.body moves focus to last focusable element inside picker
      closeBtn.blur();
      expect(document.activeElement).toBe(document.body);
      fireEvent.keyDown(document.body, { key: "Tab", shiftKey: true });
      expect(document.activeElement).toBe(optionBtn);

      // Escape from document.body closes picker WITHOUT reaching underlying window keydown listener
      optionBtn.blur();
      expect(document.activeElement).toBe(document.body);
      underlyingWindowKeyDown.mockClear();
      fireEvent.keyDown(document.body, { key: "Escape" });
      expect(onClose).toHaveBeenCalledTimes(1);
      expect(underlyingWindowKeyDown).not.toHaveBeenCalled();
    } finally {
      window.removeEventListener("keydown", underlyingWindowKeyDown);
    }
  });

  it("restores focus to the triggering element on unmount", () => {
    const graph = buildPickerTestGraph();
    const trigger = document.createElement("button");
    trigger.textContent = "Open picker";
    document.body.appendChild(trigger);
    trigger.focus();
    expect(document.activeElement).toBe(trigger);

    const { unmount } = render(
      <PrecedenceCandidatePicker
        title="Blocked By"
        graph={graph}
        options={[]}
        onToggleOption={vi.fn()}
        onClose={vi.fn()}
      />,
    );

    // Focus moved into dialog searchbox
    expect(document.activeElement).toBe(screen.getByRole("searchbox"));

    unmount();
    expect(document.activeElement).toBe(trigger);
    trigger.remove();
  });

  it("intercepts onPointerDown with preventDefault on candidate buttons to prevent mobile soft-keyboard blur", () => {
    const graph = buildPickerTestGraph();
    const options: readonly PrecedenceCandidateOption[] = [
      {
        id: "g_permit",
        entityType: "gate",
        title: "City Permit",
        statusLabel: "Gate · Locked",
        isResolved: false,
        check: { allowed: true },
        isSelected: false,
      },
    ];

    render(
      <PrecedenceCandidatePicker
        title="Blocked By"
        graph={graph}
        options={options}
        onToggleOption={vi.fn()}
        onClose={vi.fn()}
      />,
    );

    const candidateBtn = screen.getByRole("button", { name: /city permit/i });
    const pointerDownEvent = new MouseEvent("pointerdown", { cancelable: true, bubbles: true });
    candidateBtn.dispatchEvent(pointerDownEvent);

    expect(pointerDownEvent.defaultPrevented).toBe(true);
  });

  it("activates the first allowed candidate when Enter is pressed in the search input", () => {
    const graph = buildPickerTestGraph();
    const onToggleOption = vi.fn();
    const options: readonly PrecedenceCandidateOption[] = [
      {
        id: "g_permit",
        entityType: "gate",
        title: "City Permit",
        statusLabel: "Gate · Locked",
        isResolved: false,
        check: { allowed: true },
        isSelected: false,
      },
    ];

    render(
      <PrecedenceCandidatePicker
        title="Blocked By"
        graph={graph}
        options={options}
        onToggleOption={onToggleOption}
        onClose={vi.fn()}
      />,
    );

    const searchInput = screen.getByRole("searchbox");
    fireEvent.change(searchInput, { target: { value: "City" } });
    fireEvent.keyDown(searchInput, { key: "Enter" });

    expect(onToggleOption).toHaveBeenCalledWith("g_permit");
  });

  it("does not activate candidate on Enter when IME is actively composing", () => {
    const graph = buildPickerTestGraph();
    const onToggleOption = vi.fn();
    const options: readonly PrecedenceCandidateOption[] = [
      {
        id: "g_permit",
        entityType: "gate",
        title: "City Permit",
        statusLabel: "Gate · Locked",
        isResolved: false,
        check: { allowed: true },
        isSelected: false,
      },
    ];

    render(
      <PrecedenceCandidatePicker
        title="Blocked By"
        graph={graph}
        options={options}
        onToggleOption={onToggleOption}
        onClose={vi.fn()}
      />,
    );

    const searchInput = screen.getByRole("searchbox");
    fireEvent.change(searchInput, { target: { value: "City" } });
    fireEvent.keyDown(searchInput, { key: "Enter", isComposing: true });

    expect(onToggleOption).not.toHaveBeenCalled();
  });

  it("stages selections locally in multiSelect mode, commits only on explicit Link N items CTA, and guards dirty backdrop/Escape/X closes", async () => {
    const user = userEvent.setup();
    const graph = buildPickerTestGraph();
    const onToggleOption = vi.fn();
    const onConfirmSelection = vi.fn();
    const onClose = vi.fn();

    const options: readonly PrecedenceCandidateOption[] = [
      {
        id: "g_permit",
        entityType: "gate",
        title: "City Permit",
        statusLabel: "Gate · Locked",
        isResolved: false,
        check: { allowed: true },
        isSelected: false,
      },
      {
        id: "d_shower",
        entityType: "deliverable",
        title: "Shower Enclosure",
        statusLabel: "Deliverable · Planned",
        isResolved: false,
        check: { allowed: true },
        isSelected: false,
      },
    ];

    const { container } = render(
      <PrecedenceCandidatePicker
        title="Blocked By"
        graph={graph}
        options={options}
        multiSelect
        onToggleOption={onToggleOption}
        onConfirmSelection={onConfirmSelection}
        onClose={onClose}
      />,
    );

    // Header close button must NOT masquerade as "Done selecting"
    expect(screen.queryByRole("button", { name: /Done selecting/i })).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Close picker" })).toBeInTheDocument();

    // Primary commit button is disabled when 0 changes are staged
    const initialConfirm = screen.getByRole("button", { name: /^Link items$/i });
    expect(initialConfirm).toBeDisabled();

    // Tapping candidates stages them locally without invoking parent callbacks yet
    const permitBtn = screen.getByRole("button", { name: /city permit/i });
    const showerBtn = screen.getByRole("button", { name: /shower enclosure/i });
    await user.click(permitBtn);
    expect(permitBtn).toHaveAttribute("aria-pressed", "true");
    expect(onToggleOption).not.toHaveBeenCalled();
    expect(onConfirmSelection).not.toHaveBeenCalled();

    const confirmOne = screen.getByRole("button", { name: /^Link 1 item$/i });
    expect(confirmOne).toBeEnabled();

    await user.click(showerBtn);
    expect(showerBtn).toHaveAttribute("aria-pressed", "true");
    expect(screen.getByRole("button", { name: /^Link 2 items$/i })).toBeEnabled();
    expect(onToggleOption).not.toHaveBeenCalled();
    expect(onConfirmSelection).not.toHaveBeenCalled();

    // Pressing Escape when dirty opens "Link 2 items?" / "Discard" prompt (never silently saves or discards)
    fireEvent.keyDown(window, { key: "Escape" });
    expect(onClose).not.toHaveBeenCalled();
    expect(onConfirmSelection).not.toHaveBeenCalled();
    const prompt = screen.getByRole("alertdialog", { name: /unsaved selections/i });
    expect(within(prompt).getByText(/Link 2 items\?/i)).toBeInTheDocument();

    // Keep selecting returns to staging intact
    await user.click(within(prompt).getByRole("button", { name: /keep selecting/i }));
    expect(screen.queryByRole("alertdialog")).not.toBeInTheDocument();
    expect(permitBtn).toHaveAttribute("aria-pressed", "true");
    expect(showerBtn).toHaveAttribute("aria-pressed", "true");

    // Backdrop click when dirty also triggers the same prompt
    const scrim = container.querySelector('button[aria-hidden="true"]');
    expect(scrim).not.toBeNull();
    if (scrim !== null) {
      await user.click(scrim);
    }
    const backdropPrompt = screen.getByRole("alertdialog", { name: /unsaved selections/i });
    expect(within(backdropPrompt).getByText(/Link 2 items\?/i)).toBeInTheDocument();

    // Clicking Link 2 items commits both staged items in one call and closes
    await user.click(within(backdropPrompt).getByRole("button", { name: /^Link 2 items$/i }));
    expect(onConfirmSelection).toHaveBeenCalledTimes(1);
    expect(onConfirmSelection).toHaveBeenCalledWith(["g_permit", "d_shower"]);
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it("discards staged selections cleanly without mutating when clicking Discard in dirty prompt", async () => {
    const user = userEvent.setup();
    const graph = buildPickerTestGraph();
    const onConfirmSelection = vi.fn();
    const onClose = vi.fn();

    render(
      <PrecedenceCandidatePicker
        title="Blocked By"
        graph={graph}
        options={[
          {
            id: "g_permit",
            entityType: "gate",
            title: "City Permit",
            statusLabel: "Gate · Locked",
            check: { allowed: true },
            isSelected: false,
          },
        ]}
        multiSelect
        onToggleOption={vi.fn()}
        onConfirmSelection={onConfirmSelection}
        onClose={onClose}
      />,
    );

    await user.click(screen.getByRole("button", { name: /city permit/i }));
    await user.click(screen.getByRole("button", { name: "Close picker" }));
    const prompt = screen.getByRole("alertdialog", { name: /unsaved selections/i });
    await user.click(within(prompt).getByRole("button", { name: /^Discard$/i }));

    expect(onConfirmSelection).not.toHaveBeenCalled();
    expect(onClose).toHaveBeenCalledTimes(1);
  });
});

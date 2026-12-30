import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type React from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  addDependency,
  type CasaOpsGraph,
  createBundle,
  createContact,
  createDeliverable,
  createEmptyGraph,
  createFixture,
  createGate,
  createSnapshotEnvelope,
  createSpace,
  createTask,
  deleteEntity,
  type EntityId,
  type IsoDate,
  type IsoTimestamp,
  type MutationContext,
  transitionStatus,
} from "../../domain";
import { createCasaOpsMemoryStorage } from "../../storage";
import { CasaOpsAppProvider } from "../state/CasaOpsAppProvider";
import { type CaptureContext, CasaOpsAppContext, useCasaOpsApp } from "../state/context";
import { QuickCaptureDrawer, type QuickCaptureDrawerProps } from "./QuickCaptureDrawer";

const NOW: IsoTimestamp = "2026-04-10T12:00:00Z";
const TODAY: IsoDate = "2026-04-10";

function makeCtx(prefix = "seed"): MutationContext {
  let counter = 0;
  return {
    now: NOW,
    nextId: () => {
      counter += 1;
      return `${prefix}_${counter}`;
    },
  };
}

function unwrap<T>(
  res: { readonly ok: true; readonly value: T } | { readonly ok: false; readonly error: unknown },
): T {
  if (!res.ok) {
    throw new Error(`Expected ok result, got error: ${JSON.stringify(res.error)}`);
  }
  return res.value;
}

function createTestGraph(): {
  readonly graph: CasaOpsGraph;
  readonly spaceId: EntityId;
  readonly bundleId: EntityId;
  readonly contactId: EntityId;
  readonly deliverableId: EntityId;
  readonly doneDeliverableId: EntityId;
  readonly gateId: EntityId;
  readonly unlockedGateId: EntityId;
  readonly taskId: EntityId;
  readonly discoveryTaskId: EntityId;
  readonly dependentTaskId: EntityId;
  readonly fixtureId: EntityId;
} {
  const ctx = makeCtx("fx");
  let g = createEmptyGraph();

  g = unwrap(createSpace(g, { id: "sp_bath", title: "Bath 1" }, ctx)).graph;
  g = unwrap(createSpace(g, { id: "sp_kitchen", title: "Kitchen" }, ctx)).graph;
  g = unwrap(
    createFixture(
      g,
      { id: "fx_fridge", title: "Fridge", space_id: "sp_kitchen", kind: "appliance" },
      ctx,
    ),
  ).graph;
  g = unwrap(
    createBundle(g, { id: "bd_glass", title: "Glass Vendor Batch", kind: "vendor_quote" }, ctx),
  ).graph;
  g = unwrap(
    createContact(g, { id: "ct_alex", name: "Alex Rivera", role_or_trade: "Glazier" }, ctx),
  ).graph;
  g = unwrap(
    createDeliverable(g, { id: "dl_shower", title: "Shower Enclosure", priority: "P1" }, ctx),
  ).graph;
  g = unwrap(
    createDeliverable(g, { id: "dl_done", title: "Old Vanity", priority: "P2" }, ctx),
  ).graph;
  g = unwrap(transitionStatus(g, "dl_done", "done", ctx, TODAY)).graph;
  g = unwrap(createGate(g, { id: "gt_permit", title: "City Permit Approval" }, ctx)).graph;
  g = unwrap(createGate(g, { id: "gt_unlocked", title: "HOA Pre-Approval" }, ctx)).graph;
  g = unwrap(transitionStatus(g, "gt_unlocked", "unlocked", ctx, TODAY)).graph;
  g = unwrap(
    createTask(g, { id: "tk_tile", title: "Order Floor Tile", execution_type: "purchase" }, ctx),
  ).graph;
  g = unwrap(
    createTask(
      g,
      { id: "tk_disc", title: "Research Shower Glass", execution_type: "discovery" },
      ctx,
    ),
  ).graph;
  g = unwrap(
    createTask(g, { id: "tk_gutter", title: "Final Bathroom Seal", execution_type: "diy" }, ctx),
  ).graph;
  g = unwrap(addDependency(g, "tk_gutter", "dl_shower")).graph;

  return {
    graph: g,
    spaceId: "sp_bath",
    bundleId: "bd_glass",
    contactId: "ct_alex",
    deliverableId: "dl_shower",
    doneDeliverableId: "dl_done",
    gateId: "gt_permit",
    unlockedGateId: "gt_unlocked",
    taskId: "tk_tile",
    discoveryTaskId: "tk_disc",
    dependentTaskId: "tk_gutter",
    fixtureId: "fx_fridge",
  };
}

function mockMatchMedia(isDesktop: boolean): void {
  Object.defineProperty(window, "matchMedia", {
    writable: true,
    configurable: true,
    value: vi.fn().mockImplementation((query: string) => ({
      matches: isDesktop && query.includes("min-width: 768px"),
      media: query,
      onchange: null,
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
      addListener: vi.fn(),
      removeListener: vi.fn(),
      dispatchEvent: vi.fn(),
    })),
  });
}

interface HarnessControls {
  getApp: () => ReturnType<typeof useCasaOpsApp>;
}

function CaptureHarness({
  initialContext,
  drawerProps,
  onReady,
}: {
  readonly initialContext?: CaptureContext | null;
  readonly drawerProps?: QuickCaptureDrawerProps;
  readonly onReady: (controls: HarnessControls) => void;
}): React.JSX.Element {
  const app = useCasaOpsApp();
  onReady({ getApp: () => app });

  return (
    <div>
      <button type="button" onClick={() => app.openCapture(initialContext ?? undefined)}>
        Open Capture Trigger
      </button>
      <QuickCaptureDrawer {...drawerProps} />
      {app.refinement !== null ? (
        <div data-testid="refinement-bar">
          <span>{app.refinement.summary}</span>
          {app.refinement.promotions.map((promo) => (
            <button key={promo.label} type="button">
              {promo.label}
            </button>
          ))}
          {app.refinement.canUndo ? (
            <button type="button" onClick={() => void app.undoLastAction()}>
              Refinement Undo
            </button>
          ) : null}
        </div>
      ) : null}
      <div data-testid="discovery-open-id">{app.discoveryExpansionTaskId ?? ""}</div>
      <div data-testid="drawer-stack">{app.drawerStack.join(",")}</div>
    </div>
  );
}

async function renderWithProvider(options?: {
  readonly initialGraph?: CasaOpsGraph;
  readonly initialContext?: CaptureContext | null;
  readonly drawerProps?: QuickCaptureDrawerProps;
  readonly isDesktop?: boolean;
}) {
  mockMatchMedia(options?.isDesktop ?? true);
  const fx = createTestGraph();
  const initialGraph = options?.initialGraph ?? fx.graph;
  const storage = createCasaOpsMemoryStorage();
  const seedSave = await storage.save(createSnapshotEnvelope(initialGraph, NOW), {
    expected_revision: 0,
  });
  if (!seedSave.ok) {
    throw new Error(`Failed to seed test storage: ${JSON.stringify(seedSave.error)}`);
  }
  const saveSpy = vi.spyOn(storage, "save");

  let idSeq = 0;
  let controlsRef: HarnessControls | null = null;

  const view = render(
    <CasaOpsAppProvider
      dependencies={{
        storage,
        clock: () => NOW,
        localDateClock: () => TODAY,
        idGenerator: () => {
          idSeq += 1;
          return `qc_id_${idSeq}`;
        },
      }}
    >
      <CaptureHarness
        initialContext={options?.initialContext}
        drawerProps={options?.drawerProps}
        onReady={(controls) => {
          controlsRef = controls;
        }}
      />
    </CasaOpsAppProvider>,
  );

  await waitFor(() => {
    const status = controlsRef?.getApp().bootStatus;
    expect(status === "ready" || status === "volatile_ready").toBe(true);
  });

  return {
    ...view,
    fx,
    storage,
    saveSpy,
    getApp: () => {
      if (controlsRef === null) {
        throw new Error("Harness not mounted");
      }
      return controlsRef.getApp();
    },
  };
}

describe("QuickCaptureDrawer", () => {
  beforeEach(() => {
    window.location.hash = "";
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it("AC-1: focuses Title on open, saves a minimal Task in 1 click, restores focus, and emits RefinementBar", async () => {
    const user = userEvent.setup();
    const onSaved = vi.fn();
    const { getApp, saveSpy } = await renderWithProvider({
      initialContext: { onSaved },
      drawerProps: {
        headerAccessorySlot: <span data-testid="header-slot">Quick</span>,
      },
      isDesktop: true,
    });

    expect(screen.queryByRole("dialog")).toBeNull();

    const trigger = screen.getByRole("button", { name: "Open Capture Trigger" });
    await user.click(trigger);

    const dialog = screen.getByRole("dialog");
    expect(dialog).toHaveAttribute("aria-modal", "true");
    expect(screen.getByTestId("header-slot")).toBeInTheDocument();

    const titleInput = screen.getByLabelText(/^Title/i);
    expect(titleInput).toHaveFocus();
    expect(screen.getByRole("tab", { name: "Task" })).toHaveAttribute("aria-selected", "true");

    await user.type(titleInput, "Buy silicone caulk");
    await user.click(screen.getByRole("button", { name: /^Save$/i }));

    await waitFor(() => {
      expect(screen.queryByRole("dialog")).toBeNull();
    });

    expect(saveSpy).toHaveBeenCalledTimes(1);
    expect(onSaved).toHaveBeenCalledTimes(1);
    const createdTasks = Object.values(getApp().graph.tasks).filter(
      (t) => t.title === "Buy silicone caulk",
    );
    expect(createdTasks).toHaveLength(1);
    expect(createdTasks[0]?.priority).toBe("P2");
    expect(createdTasks[0]?.ball_in_court).toBe("me");
    expect(createdTasks[0]?.execution_type).toBeNull();

    // Layer 3 RefinementBar rendered with [Open] & [Undo]
    const bar = screen.getByTestId("refinement-bar");
    expect(within(bar).getByText('Added "Buy silicone caulk"')).toBeInTheDocument();
    expect(within(bar).getByRole("button", { name: "Open" })).toBeInTheDocument();
    expect(trigger).toHaveFocus();
  });

  it("AC-1: enforces mobile (< 768px) progressive disclosure and auto-promotes Check-In Date on Waiting on External", async () => {
    const user = userEvent.setup();
    const { fx } = await renderWithProvider({
      initialContext: { spaceId: fx_spaceId() },
      isDesktop: false,
    });
    function fx_spaceId() {
      return "sp_bath";
    }
    void fx;

    await user.click(screen.getByRole("button", { name: "Open Capture Trigger" }));

    // Inherited chip visible immediately
    expect(screen.getByText(/Location: Bath 1/i)).toBeInTheDocument();

    // Secondary fields collapsed behind More options (1) because spaceId is set
    const moreToggle = screen.getByRole("button", { name: /More options \(1\)/i });
    expect(moreToggle).toHaveAttribute("aria-expanded", "false");
    expect(screen.queryByRole("button", { name: /^Blocked By/i })).toBeNull();
    expect(screen.queryByRole("button", { name: "+2d" })).toBeNull();

    // Switch Turn -> Waiting on External promotes Check-In Date + +2d / +1w immediately!
    await user.click(screen.getByRole("button", { name: /Waiting on External/i }));
    expect(screen.getByRole("button", { name: "+2d" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "+1w" })).toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: "+2d" }));
    expect(screen.getByDisplayValue("2026-04-12")).toBeInTheDocument();

    // Expanding More options reveals secondary chips
    await user.click(moreToggle);
    expect(screen.getByRole("button", { name: /^Blocked By/i })).toBeInTheDocument();
  });

  it("AC-1: suppresses parentTaskId for discovery tasks and offers 1-tap Expand into Follow-up Work shortcut", async () => {
    const user = userEvent.setup();
    const { getApp } = await renderWithProvider({
      initialContext: { parentTaskId: "tk_disc" },
      isDesktop: true,
    });

    await user.click(screen.getByRole("button", { name: "Open Capture Trigger" }));

    // No Part of chip for discovery task
    expect(screen.queryByText(/Part of: Research Shower Glass/i)).toBeNull();
    const expandButton = screen.getByRole("button", { name: /Expand into Follow-up Work/i });
    expect(expandButton).toBeInTheDocument();

    await user.click(expandButton);

    await waitFor(() => {
      expect(screen.queryByRole("dialog")).toBeNull();
    });
    expect(getApp().discoveryExpansionTaskId).toBe("tk_disc");
  });

  it("AC-1 & AC-2: non-destructive 4-entity switcher preserves typed text, parks incompatible chips, shows Bundle-on-Gate guidance, and handles Gate smart calendar default", async () => {
    const user = userEvent.setup();
    const { getApp } = await renderWithProvider({
      initialContext: { bundleId: "bd_glass", spaceId: "sp_bath", defaultBallInCourt: "external" },
      isDesktop: true,
    });

    await user.click(screen.getByRole("button", { name: "Open Capture Trigger" }));

    await user.type(screen.getByLabelText(/^Title/i), "City Water Inspection");

    // Switch to Gate tab
    await user.click(screen.getByRole("tab", { name: "Gate" }));
    expect(screen.getByLabelText(/^Title/i)).toHaveValue("City Water Inspection");
    expect(screen.getByText(/Gates don't join a bundle directly/i)).toBeInTheDocument();
    expect(screen.getByText(/Auto \(matches blocked items, or P3\)/i)).toBeInTheDocument();

    // Setting Unlock Date auto-switches Turn from Waiting on External -> Passive / Date-Driven
    const unlockInput = screen.getByLabelText(/Unlock Date/i);
    fireEvent.change(unlockInput, { target: { value: "2026-05-20" } });
    expect(screen.getByRole("button", { name: /Passive \/ Date-Driven/i })).toHaveAttribute(
      "aria-pressed",
      "true",
    );

    // Clearing Unlock Date restores default Turn ("Waiting on External")
    await user.click(screen.getByRole("button", { name: /Clear unlock date/i }));
    expect(screen.getByRole("button", { name: /Waiting on External/i })).toHaveAttribute(
      "aria-pressed",
      "true",
    );

    // Switch to Contact tab -> Candidate for Bundle chip visible, Name preserved
    await user.click(screen.getByRole("tab", { name: "Contact" }));
    expect(screen.getByLabelText(/^Name/i)).toHaveValue("City Water Inspection");
    expect(screen.getByText(/Candidate for: Glass Vendor Batch/i)).toBeInTheDocument();

    // Switch back to Task tab -> Space & Bundle chips restored!
    await user.click(screen.getByRole("tab", { name: "Task" }));
    expect(screen.getByText(/Location: Bath 1/i)).toBeInTheDocument();
    expect(screen.getByText(/Bundle: Glass Vendor Batch/i)).toBeInTheDocument();

    // Switch back to Gate and save -> commits Gate with priority null and zero in_space/in_bundle edges
    await user.click(screen.getByRole("tab", { name: "Gate" }));
    fireEvent.change(screen.getByLabelText(/Unlock Date/i), { target: { value: "2026-05-20" } });
    await user.click(screen.getByRole("button", { name: /^Save$/i }));

    await waitFor(() => {
      expect(screen.queryByRole("dialog")).toBeNull();
    });
    const createdGate = Object.values(getApp().graph.gates).find(
      (g) => g.title === "City Water Inspection",
    );
    expect(createdGate).toBeDefined();
    expect(createdGate?.priority).toBeNull();
    expect(createdGate?.ball_in_court).toBe("none");
    expect(createdGate?.unlock_date).toBe("2026-05-20");
    expect(getApp().graph.edges.in_bundle.some((e) => e.entity_id === createdGate?.id)).toBe(false);
  });

  it("AC-3: Save & Add Another resets overrides, preserves inherited chips, shows Layer 4 inline banner with Undo and dirty-guarded Open", async () => {
    const user = userEvent.setup();
    const { getApp } = await renderWithProvider({
      initialContext: {
        spaceId: "sp_bath",
        fulfillsDeliverableId: "dl_shower",
        defaultBallInCourt: "external",
      },
      isDesktop: true,
    });

    await user.click(screen.getByRole("button", { name: "Open Capture Trigger" }));

    const titleInput = screen.getByLabelText(/^Title/i);
    await user.type(titleInput, "Order Shower Hinges");
    await user.click(screen.getByRole("button", { name: /^My Turn$/i }));
    await user.click(screen.getByRole("button", { name: /Save & Add Another/i }));

    // Drawer stays open, Layer 3 RefinementBar is suppressed, Layer 4 inline banner appears
    await waitFor(() => {
      expect(screen.getByText('Saved "Order Shower Hinges"')).toBeInTheDocument();
    });
    expect(screen.queryByTestId("refinement-bar")).toBeNull();
    expect(screen.getByLabelText(/^Title/i)).toHaveValue("");
    expect(screen.getByLabelText(/^Title/i)).toHaveFocus();

    // Inherited chips preserved & Turn reset back to inherited Waiting on External
    expect(screen.getByText(/Location: Bath 1/i)).toBeInTheDocument();
    expect(screen.getByText(/Delivers: Shower Enclosure/i)).toBeInTheDocument();
    expect(screen.getByRole("button", { name: /Waiting on External/i })).toHaveAttribute(
      "aria-pressed",
      "true",
    );

    // Start typing a dirty draft, then click Open on banner -> dirty guard prompts Discard & Open
    await user.type(screen.getByLabelText(/^Title/i), "Second item draft");
    // Note: typing next title auto-clears the saved banner per spec! So let's test Undo & dirty guard cleanly:
    expect(screen.queryByText('Saved "Order Shower Hinges"')).toBeNull();

    // Save second item with Save & Add Another, then test Undo inside Layer 4 banner
    await user.click(screen.getByRole("button", { name: /Save & Add Another/i }));
    await waitFor(() => {
      expect(screen.getByText('Saved "Second item draft"')).toBeInTheDocument();
    });

    const banner = screen.getByRole("status");
    await user.click(within(banner).getByRole("button", { name: "Undo" }));

    await waitFor(() => {
      expect(Object.values(getApp().graph.tasks).some((t) => t.title === "Second item draft")).toBe(
        false,
      );
    });
    expect(screen.getByRole("dialog")).toBeInTheDocument();

    // Save third item, dirty the next draft via Priority chip (not typing title so banner stays visible), then click Open -> dirty guard!
    await user.type(screen.getByLabelText(/^Title/i), "Third item");
    await user.click(screen.getByRole("button", { name: /Save & Add Another/i }));
    await waitFor(() => {
      expect(screen.getByText('Saved "Third item"')).toBeInTheDocument();
    });
    await user.click(screen.getByRole("button", { name: /^Priority/i }));
    await user.click(screen.getByRole("button", { name: /P0 — Urgent/i }));

    const savedBanner = screen.getByRole("status");
    await user.click(within(savedBanner).getByRole("button", { name: /^Open$/i }));

    expect(
      screen.getByText(/Discard your current draft to open "Third item"\?/i),
    ).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: /Discard & Open/i }));

    await waitFor(() => {
      expect(screen.queryByRole("dialog")).toBeNull();
    });
    expect(getApp().drawerStack).toHaveLength(1);
  });

  it("AC-4: stages + New Contact in Layer 5, supports tap-to-edit, protects Layer 4 on Escape, cites staged contact in dirty guard, and commits/undoes atomically", async () => {
    const user = userEvent.setup();
    const { getApp, saveSpy } = await renderWithProvider({
      isDesktop: true,
    });

    await user.click(screen.getByRole("button", { name: "Open Capture Trigger" }));
    await user.type(screen.getByLabelText(/^Title/i), "Schedule glass measurement");

    // Open Layer 5 Contact Picker
    await user.click(screen.getByRole("button", { name: /^Contact/i }));
    expect(screen.getByText("Alex Rivera")).toBeInTheDocument();

    // Click + New Contact
    await user.click(screen.getByRole("button", { name: /\+ New Contact/i }));
    await user.type(screen.getByLabelText(/^Name/i), "Jordan Lee");
    await user.type(screen.getByLabelText(/^Notes/i), "Gate code 1234");
    await user.click(screen.getByRole("button", { name: /Add to Task/i }));

    // Zero storage saves yet while staged!
    expect(saveSpy).toHaveBeenCalledTimes(0);
    expect(screen.getByText(/New: Jordan Lee/i)).toBeInTheDocument();

    // Tap-to-edit staged contact chip reopens InlineNewContactForm with initialDraft
    await user.click(screen.getByRole("button", { name: /Edit staged contact Jordan Lee/i }));
    const editNameInput = screen.getByLabelText(/^Name/i);
    expect(editNameInput).toHaveValue("Jordan Lee");
    await user.clear(editNameInput);
    await user.type(editNameInput, "Jordan K. Lee");
    await user.click(screen.getByRole("button", { name: /Save Contact/i }));
    expect(screen.getByText(/New: Jordan K\. Lee/i)).toBeInTheDocument();

    // Dirty guard cites 1 unsaved new contact when pressing Escape on Layer 4
    await user.keyboard("{Escape}");
    expect(
      screen.getByText(/Discard unsaved draft and 1 unsaved new contact\?/i),
    ).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: /Keep Editing/i }));

    // Save commits Contact + Task + HAS_CONTACT in ONE storage.save() call
    await user.click(screen.getByRole("button", { name: /^Save$/i }));
    await waitFor(() => {
      expect(screen.queryByRole("dialog")).toBeNull();
    });

    expect(saveSpy).toHaveBeenCalledTimes(1);
    const createdContact = Object.values(getApp().graph.contacts).find(
      (c) => c.name === "Jordan K. Lee",
    );
    const createdTask = Object.values(getApp().graph.tasks).find(
      (t) => t.title === "Schedule glass measurement",
    );
    expect(createdContact).toBeDefined();
    expect(createdTask).toBeDefined();
    expect(
      getApp().graph.edges.has_contact.some(
        (e) => e.entity_id === createdTask?.id && e.contact_id === createdContact?.id,
      ),
    ).toBe(true);

    // RefinementBar offers [Open Jordan K. Lee] alongside [Open]
    const bar = screen.getByTestId("refinement-bar");
    expect(within(bar).getByRole("button", { name: "Open Jordan K. Lee" })).toBeInTheDocument();

    // Single [Undo] reverts BOTH task and contact atomically!
    await user.click(within(bar).getByRole("button", { name: "Refinement Undo" }));
    await waitFor(() => {
      expect(Object.values(getApp().graph.contacts).some((c) => c.name === "Jordan K. Lee")).toBe(
        false,
      );
    });
    expect(
      Object.values(getApp().graph.tasks).some((t) => t.title === "Schedule glass measurement"),
    ).toBe(false);
  });

  it("AC-5: shows FULFILLS vs Prerequisite guardrail, proactive G_prec dimming with plain-English draft label, and resolved parent warning", async () => {
    const user = userEvent.setup();
    const { getApp } = await renderWithProvider({
      initialContext: { fulfillsDeliverableId: "dl_shower" },
      isDesktop: true,
    });

    await user.click(screen.getByRole("button", { name: "Open Capture Trigger" }));

    // Open Blocked By picker -> Final Bathroom Seal (tk_gutter) is proactively dimmed!
    await user.click(screen.getByRole("button", { name: /^Blocked By/i }));
    const dimmedBtn = screen.getByRole("button", { name: /Final Bathroom Seal/i });
    expect(dimmedBtn).toHaveAttribute("aria-disabled", "true");

    // Tap dimmed item -> expands CycleErrorBanner using "This new Task" (zero "__draft__")
    await user.click(dimmedBtn);
    const cycleAlert = screen.getByRole("alert");
    expect(cycleAlert.textContent).toContain("This new Task");
    expect(cycleAlert.textContent).not.toContain("__draft__");

    // Escape closes ONLY Layer 5 picker, keeping QuickCaptureDrawer open!
    await user.keyboard("{Escape}");
    expect(screen.queryByRole("heading", { name: /Blocked By/i })).toBeNull();
    expect(screen.getByRole("dialog")).toBeInTheDocument();

    // Select Type = Outreach -> triggers FULFILLS modeling guardrail
    await user.click(screen.getByRole("button", { name: /^Type/i }));
    await user.click(screen.getByRole("button", { name: /Outreach/i }));
    expect(
      screen.getByText(/Research and quoting usually finish before a deliverable starts/i),
    ).toBeInTheDocument();

    // 1-tap Switch to Prerequisite converts Delivers -> Prerequisite for
    await user.click(screen.getByRole("button", { name: /Switch to Prerequisite/i }));
    expect(screen.getByText(/Prerequisite for: Shower Enclosure/i)).toBeInTheDocument();
    expect(screen.queryByText(/Delivers: Shower Enclosure/i)).toBeNull();

    // Save wires Deliverable --DEPENDS_ON--> New Task
    await user.type(screen.getByLabelText(/^Title/i), "Get shower glass quotes");
    await user.click(screen.getByRole("button", { name: /^Save$/i }));
    await waitFor(() => {
      expect(screen.queryByRole("dialog")).toBeNull();
    });

    const created = Object.values(getApp().graph.tasks).find(
      (t) => t.title === "Get shower glass quotes",
    );
    expect(created).toBeDefined();
    expect(
      getApp().graph.edges.depends_on.some(
        (e) => e.from_id === "dl_shower" && e.to_id === created?.id,
      ),
    ).toBe(true);
    expect(getApp().graph.edges.fulfills.some((e) => e.task_id === created?.id)).toBe(false);
  });

  it("AC-5: shows inline warning immediately when targeting an already-done Deliverable", async () => {
    const user = userEvent.setup();
    await renderWithProvider({
      initialContext: { fulfillsDeliverableId: "dl_done" },
      isDesktop: true,
    });

    await user.click(screen.getByRole("button", { name: "Open Capture Trigger" }));
    expect(
      screen.getByText(
        /"Old Vanity" is already marked Done — unlink it or reopen "Old Vanity" first\./i,
      ),
    ).toBeInTheDocument();
  });

  it("AC-12: preserves typed text and staged contacts across SNAPSHOT_UPDATED while detaching deleted IDs with named notice", async () => {
    const user = userEvent.setup();
    const fx = createTestGraph();
    const ctx = makeCtx("sync");

    // Render with controlled context wrapper so we can deterministically bump lastExternalSyncSeq
    mockMatchMedia(true);
    const closeCapture = vi.fn();
    const baseValue = {
      graph: fx.graph,
      today: TODAY,
      clock: () => NOW,
      idGenerator: () => "id_1",
      captureContext: { spaceId: fx.spaceId } as CaptureContext | null,
      closeCapture,
      openDiscoveryExpansion: vi.fn(),
      inspectEntity: vi.fn(),
      commitAtomicGraphChange: vi.fn(),
      undoLastAction: vi.fn(),
      lastExternalSyncSeq: 0,
    };

    const { rerender } = render(
      <CasaOpsAppContext.Provider value={baseValue as never}>
        <QuickCaptureDrawer />
      </CasaOpsAppContext.Provider>,
    );

    await user.type(screen.getByLabelText(/^Title/i), "Install vanity mirror");
    await user.click(screen.getByRole("button", { name: /^Contact/i }));
    await user.click(screen.getByRole("button", { name: /\+ New Contact/i }));
    await user.type(screen.getByLabelText(/^Name/i), "Sam Patel");
    await user.click(screen.getByRole("button", { name: /Add to Task/i }));

    // Simulate external tab deleting Bath 1 space
    const graphAfterDelete = unwrap(deleteEntity(fx.graph, fx.spaceId, ctx)).graph;
    rerender(
      <CasaOpsAppContext.Provider
        value={
          {
            ...baseValue,
            graph: graphAfterDelete,
            lastExternalSyncSeq: 1,
          } as never
        }
      >
        <QuickCaptureDrawer />
      </CasaOpsAppContext.Provider>,
    );

    expect(screen.getByLabelText(/^Title/i)).toHaveValue("Install vanity mirror");
    expect(screen.getByText(/New: Sam Patel/i)).toBeInTheDocument();
    expect(screen.queryByText(/Location: Bath 1/i)).toBeNull();
    expect(
      screen.getByText(/Removed in another tab and detached from this draft: Location "Bath 1"/i),
    ).toBeInTheDocument();
  });

  it("AC-12: shows accessible inline validation error when submitting empty Title", async () => {
    const user = userEvent.setup();
    await renderWithProvider({ isDesktop: true });

    await user.click(screen.getByRole("button", { name: "Open Capture Trigger" }));
    await user.click(screen.getByRole("button", { name: /^Save$/i }));

    expect(screen.getByRole("alert")).toHaveTextContent(/Title is required/i);
    expect(screen.getByLabelText(/^Title/i)).toHaveAttribute("aria-invalid", "true");
  });

  it("AC-1 & AC-3: supports desktop Enter to save, Shift+Ctrl+Enter for Save & Add Another, and clean Escape close", async () => {
    const user = userEvent.setup();
    const { getApp } = await renderWithProvider({ isDesktop: true });

    await user.click(screen.getByRole("button", { name: "Open Capture Trigger" }));
    // Clean Escape closes immediately without discard dialog
    await user.keyboard("{Escape}");
    expect(screen.queryByRole("dialog")).toBeNull();

    await user.click(screen.getByRole("button", { name: "Open Capture Trigger" }));
    await user.type(screen.getByLabelText(/^Title/i), "Measure window trim");
    // Shift+Ctrl+Enter triggers Save & Add Another
    fireEvent.keyDown(window, { key: "Enter", ctrlKey: true, shiftKey: true });

    await waitFor(() => {
      expect(screen.getByText('Saved "Measure window trim"')).toBeInTheDocument();
    });
    expect(Object.values(getApp().graph.tasks).some((t) => t.title === "Measure window trim")).toBe(
      true,
    );

    // Enter in Title input triggers Save and closes drawer
    await user.type(screen.getByLabelText(/^Title/i), "Order window trim{Enter}");
    await waitFor(() => {
      expect(screen.queryByRole("dialog")).toBeNull();
    });
    expect(Object.values(getApp().graph.tasks).some((t) => t.title === "Order window trim")).toBe(
      true,
    );
  });

  it("AC-1, AC-2 & AC-5: supports Space/Bundle pickers, Deliverable save, Contact duplicate nudge, Keep as delivery step, and unlocked parent Gate warning", async () => {
    const user = userEvent.setup();
    const { getApp } = await renderWithProvider({
      initialContext: {
        fulfillsDeliverableId: "dl_shower",
        parentGateId: "gt_unlocked",
      },
      isDesktop: true,
    });

    await user.click(screen.getByRole("button", { name: "Open Capture Trigger" }));

    // Trigger FULFILLS guardrail and click "Keep as delivery step"
    await user.click(screen.getByRole("button", { name: /^Type/i }));
    await user.click(screen.getByRole("button", { name: /Discovery/i }));
    expect(
      screen.getByText(/Research and quoting usually finish before a deliverable starts/i),
    ).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: /Keep as delivery step/i }));
    expect(
      screen.queryByText(/Research and quoting usually finish before a deliverable starts/i),
    ).toBeNull();

    // Switch to Gate tab -> unlocked parent Gate warning appears
    await user.click(screen.getByRole("tab", { name: "Gate" }));
    expect(
      screen.getByText(
        /"HOA Pre-Approval" is already marked Unlocked — unlink it or reopen "HOA Pre-Approval" first\./i,
      ),
    ).toBeInTheDocument();

    // Switch to Contact tab -> duplicate name nudge with Open existing
    await user.click(screen.getByRole("tab", { name: "Contact" }));
    await user.type(screen.getByLabelText(/^Name/i), "Alex Rivera");
    expect(screen.getByText(/"Alex Rivera" is already in your Contacts/i)).toBeInTheDocument();
    expect(screen.getByRole("button", { name: /Open existing/i })).toBeInTheDocument();

    // Switch to Deliverable tab, pick Space & Bundle via Layer 5 pickers, and save
    await user.click(screen.getByRole("tab", { name: "Deliverable" }));
    await user.clear(screen.getByLabelText(/^Title/i));
    await user.type(screen.getByLabelText(/^Title/i), "Custom Mirror");

    await user.click(screen.getByRole("button", { name: /^Space/i }));
    await user.click(screen.getByRole("button", { name: "Bath 1" }));
    await user.click(screen.getByRole("button", { name: /^Link 1 item$/i }));

    await user.click(screen.getByRole("button", { name: /^Bundle/i }));
    await user.click(screen.getByRole("button", { name: "Glass Vendor Batch" }));
    await user.click(screen.getByRole("button", { name: /^Link 1 item$/i }));

    await user.click(screen.getByRole("button", { name: /^Save$/i }));
    await waitFor(() => {
      expect(screen.queryByRole("dialog")).toBeNull();
    });

    const created = Object.values(getApp().graph.deliverables).find(
      (d) => d.title === "Custom Mirror",
    );
    expect(created).toBeDefined();
    expect(
      getApp().graph.edges.in_space.some(
        (e) => e.entity_id === created?.id && e.space_id === "sp_bath",
      ),
    ).toBe(true);
    expect(
      getApp().graph.edges.in_bundle.some(
        (e) => e.entity_id === created?.id && e.bundle_id === "bd_glass",
      ),
    ).toBe(true);
  });

  it("preserves staged existing contacts when switching to + New Contact and back or saving the inline contact", async () => {
    const user = userEvent.setup();
    await renderWithProvider({ isDesktop: true });

    await user.click(screen.getByRole("button", { name: "Open Capture Trigger" }));
    await user.click(screen.getByRole("button", { name: /^Contact/i }));

    // Stage existing contact "Alex Rivera" locally without confirming yet
    const contactDialog = screen.getByRole("dialog", { name: "Select Contacts" });
    await user.click(within(contactDialog).getByRole("button", { name: /Alex Rivera/i }));
    expect(within(contactDialog).getByRole("button", { name: /^Link 1 item$/i })).toBeEnabled();

    // Switch to + New Contact, then cancel back -> Alex Rivera remains staged!
    await user.click(within(contactDialog).getByRole("button", { name: /\+ New Contact/i }));
    const newContactDialog = screen.getByRole("dialog", { name: "New Contact" });
    await user.click(within(newContactDialog).getByRole("button", { name: /^Cancel$/i }));

    const restoredContactDialog = screen.getByRole("dialog", { name: "Select Contacts" });
    expect(
      within(restoredContactDialog).getByRole("button", { name: /Alex Rivera/i }),
    ).toHaveAttribute("aria-pressed", "true");
    expect(
      within(restoredContactDialog).getByRole("button", { name: /^Link 1 item$/i }),
    ).toBeEnabled();

    // Now create a new inline contact -> both staged existing contact and new contact are attached!
    await user.click(
      within(restoredContactDialog).getByRole("button", { name: /\+ New Contact/i }),
    );
    await user.type(screen.getByLabelText(/^Name/i), "Samira Patel");
    await user.click(screen.getByRole("button", { name: /Add to Task/i }));

    expect(screen.getByText(/Contact: Alex Rivera/i)).toBeInTheDocument();
    expect(screen.getByText(/New: Samira Patel/i)).toBeInTheDocument();
  });

  it("AC-6: Task Scheduled chip shows plain-language hints and presets anchored to today and persists scheduled_date", async () => {
    const user = userEvent.setup();
    const { getApp } = await renderWithProvider({
      isDesktop: true,
    });

    await user.click(screen.getByRole("button", { name: "Open Capture Trigger" }));

    // Check-In hint visible on desktop Task view
    expect(screen.getByText("Reminder date to follow up")).toBeInTheDocument();

    // Open Scheduled inline picker
    const scheduledChip = screen.getByRole("button", { name: /^Scheduled$/i });
    await user.click(scheduledChip);

    expect(
      screen.getByText("Planned visit, work, or drop-off date — can still be done early"),
    ).toBeInTheDocument();
    expect(screen.getByRole("button", { name: /Today.*Apr 10/i })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: /Tomorrow.*Apr 11/i })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: /\+3d.*Apr 13/i })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: /\+1w.*Apr 17/i })).toBeInTheDocument();
    expect(screen.getByLabelText(/Pick scheduled date/i)).toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: /\+1w.*Apr 17/i }));
    expect(screen.getByText("Scheduled: Apr 17")).toBeInTheDocument();

    // Save & Add Another resets transient scheduledDate chip on post-save
    await user.type(screen.getByLabelText(/^Title/i), "Install towel bar");
    await user.click(screen.getByRole("button", { name: /Save & Add Another/i }));

    await waitFor(() => {
      expect(screen.getByText('Saved "Install towel bar"')).toBeInTheDocument();
    });
    const savedTask = Object.values(getApp().graph.tasks).find(
      (t) => t.title === "Install towel bar",
    );
    expect(savedTask?.scheduled_date).toBe("2026-04-17");
    expect(screen.queryByText("Scheduled: Apr 17")).toBeNull();
  });

  it("AC-6: inherits Calendar initialScheduledDate, transfers Task -> Gate into Unlock Date + Passive turn with Check-In available, and hides cleanly on Deliverable/Contact", async () => {
    const user = userEvent.setup();
    const { getApp } = await renderWithProvider({
      initialContext: {
        initialEntityType: "task",
        initialScheduledDate: "2026-05-15",
        sourceView: "focus_calendar",
      },
      isDesktop: false,
    });

    await user.click(screen.getByRole("button", { name: "Open Capture Trigger" }));

    // Inherited Scheduled chip pre-attached and removable
    expect(screen.getByText("Scheduled: May 15")).toBeInTheDocument();
    await user.type(screen.getByLabelText(/^Title/i), "Roof inspection window");

    // Switching to Deliverable hides date chip without losing title
    await user.click(screen.getByRole("tab", { name: "Deliverable" }));
    expect(screen.getByLabelText(/^Title/i)).toHaveValue("Roof inspection window");
    expect(screen.queryByText("Scheduled: May 15")).toBeNull();

    // Switching to Contact hides date chip without losing title
    await user.click(screen.getByRole("tab", { name: "Contact" }));
    expect(screen.getByLabelText(/^Name/i)).toHaveValue("Roof inspection window");
    expect(screen.queryByText("Scheduled: May 15")).toBeNull();

    // Switch back to Task -> Scheduled chip restored, then Task -> Gate transfers date!
    await user.click(screen.getByRole("tab", { name: "Task" }));
    expect(screen.getByText("Scheduled: May 15")).toBeInTheDocument();

    await user.click(screen.getByRole("tab", { name: "Gate" }));
    expect(screen.getByLabelText(/^Unlock Date$/i)).toHaveValue("2026-05-15");
    expect(
      screen.getByText(
        "Date when an external hold or availability window opens — blocks dependent work until unlocked",
      ),
    ).toBeInTheDocument();
    expect(screen.getByRole("button", { name: /Passive \/ Date-Driven/i })).toHaveAttribute(
      "aria-pressed",
      "true",
    );
    // Check-In Date is available right inside Gate capture (even on mobile!)
    const checkInInput = screen.getByLabelText(/Check-In Date/i);
    fireEvent.change(checkInInput, { target: { value: "2026-05-10" } });

    await user.click(screen.getByRole("button", { name: /^Save$/i }));
    await waitFor(() => {
      expect(screen.queryByRole("dialog")).toBeNull();
    });

    const createdGate = Object.values(getApp().graph.gates).find(
      (g) => g.title === "Roof inspection window",
    );
    expect(createdGate).toBeDefined();
    expect(createdGate?.unlock_date).toBe("2026-05-15");
    expect(createdGate?.ball_in_court).toBe("none");
    expect(createdGate?.follow_up_date).toBe("2026-05-10");
  });

  it("AC-6: keeps Scheduled date input mounted during native edits, closes via Done, and tracks cleared inherited date via native input", async () => {
    const user = userEvent.setup();
    await renderWithProvider({
      initialContext: {
        initialEntityType: "task",
        initialScheduledDate: "2026-05-15",
        sourceView: "focus_calendar",
      },
      isDesktop: true,
    });

    await user.click(screen.getByRole("button", { name: "Open Capture Trigger" }));
    expect(screen.getByRole("button", { name: "Scheduled: May 15" })).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /^Scheduled$/i })).toBeNull();

    // Open Scheduled inline popover and clear via native date input -> popover stays open & records removedInheritedKeys
    await user.click(screen.getByRole("button", { name: "Scheduled: May 15" }));
    const dateInput = screen.getByLabelText(/Pick scheduled date/i);
    fireEvent.change(dateInput, { target: { value: "" } });
    expect(screen.getByLabelText(/Pick scheduled date/i)).toBeInTheDocument();
    expect(screen.queryByText("Scheduled: May 15")).toBeNull();
    expect(screen.getByRole("button", { name: /^Scheduled$/i })).toBeInTheDocument();

    // Typing/changing date via native input keeps popover open until Done is clicked
    fireEvent.change(dateInput, { target: { value: "2026-05-20" } });
    expect(screen.getByLabelText(/Pick scheduled date/i)).toBeInTheDocument();
    expect(screen.getByText("Scheduled: May 20")).toBeInTheDocument();

    // Close popover with Done button
    await user.click(screen.getByRole("button", { name: /^Done$/i }));
    expect(screen.queryByLabelText(/Pick scheduled date/i)).toBeNull();

    // Save & Add Another does NOT re-attach the previously cleared inherited initialScheduledDate
    await user.type(screen.getByLabelText(/^Title/i), "Inspect roof flashing");
    await user.click(screen.getByRole("button", { name: /Save & Add Another/i }));
    await waitFor(() => {
      expect(screen.getByText('Saved "Inspect roof flashing"')).toBeInTheDocument();
    });
    expect(screen.queryByText("Scheduled: May 15")).toBeNull();
    expect(screen.queryByText("Scheduled: May 20")).toBeNull();
  });

  it("AC-2, AC-3, AC-4: supports Repeat picker, Fixture picker with inherited room badge, and Already done today? atomic commit", async () => {
    const user = userEvent.setup();
    const { getApp, saveSpy } = await renderWithProvider({
      isDesktop: false,
    });

    await user.click(screen.getByRole("button", { name: "Open Capture Trigger" }));
    await user.type(screen.getByLabelText(/^Title/i), "Replace fridge water filter");

    // Open Fixture picker directly from primary mobile chip row
    await user.click(screen.getByRole("button", { name: /^Fixture/i }));
    await user.click(screen.getByRole("button", { name: /Fridge · Kitchen/i }));
    await user.click(screen.getByRole("button", { name: /Link 1 item/i }));

    // Inherited room badge shown automatically without duplicate IN_SPACE
    expect(screen.getByText(/Fixture: Fridge · Kitchen/i)).toBeInTheDocument();
    expect(screen.getByText(/Room: Kitchen \(via fixture\)/i)).toBeInTheDocument();

    // Open Repeat picker and pick Every 3 months (after done)
    await user.click(screen.getByRole("button", { name: /^Repeat/i }));
    await user.click(screen.getByRole("button", { name: "Every 3 months (after done)" }));

    // Auto-date computed to today (Apr 10) and Already done today? toggle appears
    expect(screen.getByRole("button", { name: /Scheduled: Apr 10/i })).toBeInTheDocument();
    const alreadyDoneCheckbox = screen.getByLabelText(/Already done today\?/i);
    await user.click(alreadyDoneCheckbox);

    expect(screen.getByText(/Logs done today · Next due Jul 10/i)).toBeInTheDocument();
    const noteInput = screen.getByLabelText(/Completion note/i);
    await user.type(noteInput, "Model XWF filter");

    await user.click(screen.getByRole("button", { name: /^Save$/i }));

    await waitFor(() => {
      expect(screen.queryByRole("dialog")).toBeNull();
    });

    expect(saveSpy).toHaveBeenCalledTimes(1);
    const created = Object.values(getApp().graph.tasks).find(
      (t) => t.title === "Replace fridge water filter",
    );
    expect(created).toBeDefined();
    expect(created?.scheduled_date).toBe("2026-07-10");
    expect(created?.recurrence).toEqual({
      mode: "after_completion",
      interval: 3,
      unit: "month",
    });
    expect(
      getApp().graph.edges.targets.some(
        (e) => e.entity_id === created?.id && e.fixture_id === "fx_fridge",
      ),
    ).toBe(true);
    expect(
      getApp().graph.timeline.some(
        (entry) =>
          entry.entity_id === created?.id &&
          entry.kind === "system" &&
          entry.event.type === "occurrence_completed" &&
          entry.event.note === "Model XWF filter",
      ),
    ).toBe(true);

    // Atomic toast from createRecurringTaskDoneToday
    const bar = screen.getByTestId("refinement-bar");
    expect(within(bar).getByText(/Marked done · Next due Jul 10/i)).toBeInTheDocument();
  });

  it("AC-2: disables Repeat with visible inline mobile-safe guidance when pre-linked to FULFILLS and keeps Scheduled optional when blocked", async () => {
    const user = userEvent.setup();
    const { rerender: _r } = { rerender: null };
    void _r;

    const first = await renderWithProvider({
      initialContext: { fulfillsDeliverableId: "dl_shower" },
      isDesktop: false,
    });
    await user.click(screen.getByRole("button", { name: "Open Capture Trigger" }));

    expect(screen.getByRole("button", { name: /^Repeat/i })).toBeDisabled();
    expect(
      screen.getByText(
        /Only regular tasks \(not tied to a renovation item or subtasks\) can repeat/i,
      ),
    ).toBeInTheDocument();
    // Fixture chip hidden while FULFILLS is attached
    expect(screen.queryByRole("button", { name: /^Fixture/i })).toBeNull();
    void first;
  });

  it("AC-2, AC-3: consumes initialTitle, initialRecurrence, initialExecutionType, initialPriority, and fixtureIds from context", async () => {
    const user = userEvent.setup();
    await renderWithProvider({
      initialContext: {
        initialEntityType: "task",
        initialTitle: "Clean dryer vent",
        initialRecurrence: { mode: "after_completion", interval: 6, unit: "month" },
        initialExecutionType: "diy",
        initialPriority: "P1",
        fixtureIds: ["fx_fridge"],
        sourceView: "focus_routines",
      },
      isDesktop: true,
    });

    await user.click(screen.getByRole("button", { name: "Open Capture Trigger" }));

    expect(screen.getByRole("heading", { name: "New Routine" })).toBeInTheDocument();
    expect(screen.queryByRole("tablist", { name: "Item type" })).not.toBeInTheDocument();
    expect(screen.getByLabelText(/^Title/i)).toHaveValue("Clean dryer vent");
    const repeatChip = screen.getByRole("button", { name: /Repeat: Every 6 months after done/i });
    expect(repeatChip).toBeInTheDocument();
    await user.click(repeatChip);
    expect(screen.queryByRole("button", { name: "Off (One-time)" })).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Weekly (after done)" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: /Priority: P1/i })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: /Type: DIY/i })).toBeInTheDocument();
    expect(screen.getByText(/Fixture: Fridge · Kitchen/i)).toBeInTheDocument();
  });

  it("AC-4 regression: Already done today? preview matches persisted scheduled_date for a future fixed_calendar rule", async () => {
    const user = userEvent.setup();
    const { getApp } = await renderWithProvider({
      initialContext: {
        initialEntityType: "task",
        initialRecurrence: {
          mode: "fixed_calendar",
          interval: 1,
          unit: "year",
          month: 10,
          day_of_month: 15,
          anchor_date: "2026-10-15",
        },
      },
      isDesktop: true,
    });

    await user.click(screen.getByRole("button", { name: "Open Capture Trigger" }));
    await user.type(screen.getByLabelText(/^Title/i), "Flush outdoor spigots");

    // Today is 2026-04-10, rule is Yearly on Oct 15 -> preview & persisted date must both be Oct 15 (2026-10-15)
    await user.click(screen.getByLabelText(/Already done today\?/i));
    expect(screen.getByText(/Logs done today · Next due Oct 15/i)).toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: /^Save$/i }));
    await waitFor(() => {
      expect(screen.queryByRole("dialog")).toBeNull();
    });

    const created = Object.values(getApp().graph.tasks).find(
      (t) => t.title === "Flush outdoor spigots",
    );
    expect(created?.scheduled_date).toBe("2026-10-15");
  });
});

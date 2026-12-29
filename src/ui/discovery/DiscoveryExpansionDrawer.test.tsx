import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type React from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  addDependency,
  addFulfills,
  addInBundle,
  addInSpace,
  type CasaOpsGraph,
  createBundle,
  createContact,
  createDeliverable,
  createEmptyGraph,
  createGate,
  createSnapshotEnvelope,
  createSpace,
  createTask,
  type EntityId,
  type IsoDate,
  type IsoTimestamp,
  type MutationContext,
  setParent,
  transitionStatus,
} from "../../domain";
import {
  type CasaOpsPayloadSummary,
  createCasaOpsMemoryStorage,
  type StorageAdapter,
  type StorageChangeEvent,
} from "../../storage";
import { CasaOpsAppProvider } from "../state/CasaOpsAppProvider";
import { useCasaOpsApp } from "../state/context";
import { DiscoveryExpansionDrawer } from "./DiscoveryExpansionDrawer";
import { DiscoveryFulfillsRepairBanner } from "./DiscoveryFulfillsRepairBanner";

const TODAY: IsoDate = "2026-06-15";
const NOW: IsoTimestamp = "2026-06-15T10:00:00.000Z";

function makeCtx(prefix = "seed"): MutationContext {
  let seq = 0;
  return {
    now: NOW,
    nextId: () => {
      seq += 1;
      return `${prefix}_${seq}`;
    },
  };
}

function unwrap<T>(
  res: { readonly ok: true; readonly value: T } | { readonly ok: false; readonly error: unknown },
): T {
  if (!res.ok) {
    throw new Error(`Unexpected domain error: ${JSON.stringify(res.error)}`);
  }
  return res.value;
}

function mockViewport(isDesktop: boolean): void {
  Object.defineProperty(window, "matchMedia", {
    writable: true,
    configurable: true,
    value: vi.fn().mockImplementation((query: string) => ({
      matches: query.includes("768px") ? isDesktop : false,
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

interface BroadcastTestStorage {
  readonly storage: StorageAdapter<CasaOpsGraph, CasaOpsPayloadSummary>;
  readonly emitExternalSnapshotUpdate: (nextGraph: CasaOpsGraph) => Promise<void>;
}

function createBroadcastMemoryStorage(initialGraph: CasaOpsGraph): BroadcastTestStorage {
  const inner = createCasaOpsMemoryStorage();
  const listeners = new Set<(event: StorageChangeEvent) => void>();
  let seeded = false;

  const ensureSeeded = async (): Promise<void> => {
    if (seeded) return;
    seeded = true;
    const envelope = createSnapshotEnvelope(initialGraph, NOW);
    const res = await inner.save(envelope, { now: NOW });
    if (!res.ok) {
      throw new Error(`Failed to seed memory storage: ${res.error.message}`);
    }
  };

  const storage: StorageAdapter<CasaOpsGraph, CasaOpsPayloadSummary> = new Proxy(inner, {
    get(target, prop, receiver) {
      if (prop === "load") {
        return async () => {
          await ensureSeeded();
          return target.load();
        };
      }
      if (prop === "subscribe") {
        return (listener: (event: StorageChangeEvent) => void) => {
          listeners.add(listener);
          const innerUnsub = target.subscribe(listener);
          return () => {
            listeners.delete(listener);
            innerUnsub();
          };
        };
      }
      const value = Reflect.get(target, prop, receiver);
      return typeof value === "function" ? value.bind(target) : value;
    },
  });

  const emitExternalSnapshotUpdate = async (nextGraph: CasaOpsGraph): Promise<void> => {
    await ensureSeeded();
    const envelope = createSnapshotEnvelope(nextGraph, NOW);
    const saveRes = await inner.save(envelope, { now: NOW });
    if (!saveRes.ok) {
      throw new Error(`Failed to save external snapshot: ${saveRes.error.message}`);
    }
    const event: StorageChangeEvent = {
      type: "SNAPSHOT_UPDATED",
      source_tab_id: "external-tab",
      revision: saveRes.value.revision,
      cause: "save",
    };
    for (const listener of listeners) {
      listener(event);
    }
  };

  return { storage, emitExternalSnapshotUpdate };
}

interface HarnessState {
  graph: CasaOpsGraph;
  refinementSummary: string | null;
  refinementPromotions: readonly string[];
  openDiscoveryExpansion: (taskId: EntityId) => void;
  undoLastAction: () => Promise<boolean>;
}

function TestHarness({
  discoveryId,
  showDetailRepairBanner = false,
  aiAssistSlot,
  onState,
}: {
  readonly discoveryId: EntityId;
  readonly showDetailRepairBanner?: boolean;
  readonly aiAssistSlot?: React.ReactNode;
  readonly onState: (state: HarnessState) => void;
}): React.JSX.Element {
  const app = useCasaOpsApp();
  onState({
    graph: app.graph,
    refinementSummary: app.refinement?.summary ?? null,
    refinementPromotions: app.refinement?.promotions.map((p) => p.label) ?? [],
    openDiscoveryExpansion: app.openDiscoveryExpansion,
    undoLastAction: app.undoLastAction,
  });

  return (
    <div>
      <button type="button" onClick={() => app.openDiscoveryExpansion(discoveryId)}>
        Expand into Follow-up Work
      </button>
      {app.refinement !== null ? (
        <div data-testid="refinement-bar">
          <span>{app.refinement.summary}</span>
          {app.refinement.promotions.map((p) => (
            <span key={p.label}>{p.label}</span>
          ))}
          {app.refinement.canUndo ? (
            <button type="button" onClick={() => void app.undoLastAction()}>
              Refinement Undo
            </button>
          ) : null}
        </div>
      ) : null}
      {showDetailRepairBanner ? (
        <DiscoveryFulfillsRepairBanner discoveryId={discoveryId} presentation="detail" />
      ) : null}
      <DiscoveryExpansionDrawer aiAssistSlot={aiAssistSlot} />
    </div>
  );
}

function buildRichDiscoveryFixture(): CasaOpsGraph {
  const ctx = makeCtx("fx");
  let g = createEmptyGraph();

  g = unwrap(createSpace(g, { id: "space_roof", title: "Attic & Roof" }, ctx)).graph;
  g = unwrap(createSpace(g, { id: "space_bath", title: "Hall Bathroom" }, ctx)).graph;
  g = unwrap(
    createBundle(g, { id: "bundle_spring", title: "Spring Repairs", kind: "work_window" }, ctx),
  ).graph;
  g = unwrap(
    createContact(g, { id: "contact_alex", name: "Alex Rivera", role_or_trade: "Roofer" }, ctx),
  ).graph;
  g = unwrap(
    createTask(
      g,
      {
        id: "task_disc",
        title: "Inspect Skylight Leak",
        execution_type: "discovery",
        priority: "P2",
      },
      ctx,
    ),
  ).graph;
  g = unwrap(
    createDeliverable(
      g,
      {
        id: "deliv_skylight",
        title: "Skylight Glass Sealed",
        priority: "P1",
      },
      ctx,
    ),
  ).graph;
  g = unwrap(
    createDeliverable(
      g,
      {
        id: "deliv_done",
        title: "Roof Inspection Report",
        priority: "P2",
      },
      ctx,
    ),
  ).graph;
  g = unwrap(
    createDeliverable(
      g,
      {
        id: "deliv_canceled",
        title: "Canceled Awning",
        priority: "P3",
      },
      ctx,
    ),
  ).graph;
  g = unwrap(
    createTask(
      g,
      { id: "task_sealant", title: "Buy Silicone Sealant", execution_type: "purchase" },
      ctx,
    ),
  ).graph;

  g = unwrap(addInSpace(g, "task_disc", "space_roof")).graph;
  g = unwrap(addInBundle(g, "task_disc", "bundle_spring")).graph;
  g = unwrap(addDependency(g, "deliv_skylight", "task_disc")).graph;
  g = unwrap(addFulfills(g, "task_sealant", "deliv_skylight")).graph;
  g = unwrap(transitionStatus(g, "deliv_done", "done", ctx, TODAY)).graph;
  g = unwrap(transitionStatus(g, "deliv_canceled", "canceled", ctx, TODAY)).graph;

  return g;
}

describe("DiscoveryExpansionDrawer & DiscoveryFulfillsRepairBanner", () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("renders context header, inherited priority/Space/Bundle, Follows cue, aiAssistSlot, and commits multi-row expansion with staged contact & Undo (AC-9, AC-10)", async () => {
    mockViewport(true);
    const user = userEvent.setup();
    const initialGraph = buildRichDiscoveryFixture();
    const { storage } = createBroadcastMemoryStorage(initialGraph);
    const stateRef: { current: HarnessState | null } = { current: null };
    let idSeq = 0;

    render(
      <CasaOpsAppProvider
        dependencies={{
          storage,
          clock: () => NOW,
          localDateClock: () => TODAY,
          idGenerator: () => {
            idSeq += 1;
            return `gen_${idSeq}`;
          },
        }}
      >
        <TestHarness
          discoveryId="task_disc"
          aiAssistSlot={<button type="button">Suggest steps</button>}
          onState={(s) => {
            stateRef.current = s;
          }}
        />
      </CasaOpsAppProvider>,
    );

    const openBtn = await screen.findByRole("button", { name: "Expand into Follow-up Work" });
    await user.click(openBtn);

    const dialog = await screen.findByRole("dialog", { name: /Expand into Follow-up Work/i });
    expect(within(dialog).getByText("Inspect Skylight Leak")).toBeInTheDocument();
    expect(within(dialog).getByText("Suggest steps")).toBeInTheDocument();
    expect(within(dialog).getByText(/Follows:\s*Inspect Skylight Leak/i)).toBeInTheDocument();
    expect(within(dialog).getAllByText("Attic & Roof").length).toBeGreaterThan(0);
    expect(within(dialog).getAllByText("Spring Repairs").length).toBeGreaterThan(0);

    // Step #1 title input auto-focused
    const step1Title = within(dialog).getByLabelText(/Step #1 title/i);
    expect(step1Title).toHaveFocus();

    // Fill Step #1 (Task) + stage an inline new contact via Layer 5
    await user.type(step1Title, "Request Glazier Quote");
    await user.click(within(dialog).getByRole("button", { name: /\+ Contact/i }));
    const contactPicker = await screen.findByRole("dialog", { name: /Select Contact/i });
    await user.click(within(contactPicker).getByRole("button", { name: /\+ New Contact/i }));
    await user.type(screen.getByLabelText(/Name/i), "Jordan Lee");
    await user.click(screen.getByRole("button", { name: /Add to Step #1/i }));
    expect(within(dialog).getByText(/New: Jordan Lee/i)).toBeInTheDocument();

    // Add Step #2 as Deliverable and check Hold "Skylight Glass Sealed"
    await user.click(within(dialog).getByRole("button", { name: /\+ Add Deliverable/i }));
    const step2Title = within(dialog).getByLabelText(/Step #2 title/i);
    await user.type(step2Title, "Custom Flashing Installed");

    // Hold toggle defaults OFF with helper copy
    const holdCheckbox = within(dialog).getByRole("checkbox", {
      name: /Hold "Skylight Glass Sealed" until this deliverable is done/i,
    });
    expect(holdCheckbox).not.toBeChecked();
    expect(
      within(dialog).getByText(/Off by default so side ideas don't block your plan/i),
    ).toBeInTheDocument();

    await user.click(holdCheckbox);
    expect(holdCheckbox).toBeChecked();
    // Inherited-block awareness cue cites Buy Silicone Sealant
    expect(within(dialog).getByText(/Also holds Buy Silicone Sealant/i)).toBeInTheDocument();

    // Close-out checkbox is checked by default for eligible discovery task
    const closeOutCheckbox = within(dialog).getByRole("checkbox", {
      name: /Mark "Inspect Skylight Leak" Done on save/i,
    });
    expect(closeOutCheckbox).toBeChecked();

    await user.click(within(dialog).getByRole("button", { name: /Save 2 Items & Mark Done/i }));

    await waitFor(() => {
      expect(
        screen.queryByRole("dialog", { name: /Expand into Follow-up Work/i }),
      ).not.toBeInTheDocument();
    });

    // Focus restored to trigger button
    expect(openBtn).toHaveFocus();

    // Verify graph updated atomically
    expect(stateRef.current).not.toBeNull();
    const graphAfterSave = stateRef.current?.graph;
    expect(graphAfterSave?.tasks.task_disc?.status).toBe("done");
    expect(Object.values(graphAfterSave?.contacts ?? {}).some((c) => c.name === "Jordan Lee")).toBe(
      true,
    );
    expect(
      Object.values(graphAfterSave?.deliverables ?? {}).some(
        (d) => d.title === "Custom Flashing Installed",
      ),
    ).toBe(true);

    // RefinementBar shows expansion summary & full atomic Undo reverts everything
    expect(screen.getByTestId("refinement-bar")).toHaveTextContent(
      /Expanded "Inspect Skylight Leak" into 2 items & marked Done/i,
    );
    await user.click(screen.getByRole("button", { name: "Refinement Undo" }));

    await waitFor(() => {
      expect(stateRef.current?.graph.tasks.task_disc?.status).toBe("todo");
    });
    expect(
      Object.values(stateRef.current?.graph.contacts ?? {}).some((c) => c.name === "Jordan Lee"),
    ).toBe(false);
    expect(
      Object.values(stateRef.current?.graph.deliverables ?? {}).some(
        (d) => d.title === "Custom Flashing Installed",
      ),
    ).toBe(false);
  });

  it("supports mobile < 768px + More options (N) disclosure, Switch to Prerequisite on Discovery/Outreach rows, and proactive Hold cycle dimming (AC-9, AC-10)", async () => {
    mockViewport(false);
    const user = userEvent.setup();
    const initialGraph = buildRichDiscoveryFixture();
    const { storage } = createBroadcastMemoryStorage(initialGraph);

    render(
      <CasaOpsAppProvider
        dependencies={{
          storage,
          clock: () => NOW,
          localDateClock: () => TODAY,
        }}
      >
        <TestHarness discoveryId="task_disc" onState={() => {}} />
      </CasaOpsAppProvider>,
    );

    await user.click(await screen.findByRole("button", { name: "Expand into Follow-up Work" }));
    const dialog = await screen.findByRole("dialog", { name: /Expand into Follow-up Work/i });

    // Mobile progressive disclosure starts collapsed
    const moreBtn = within(dialog).getByRole("button", { name: /More options/i });
    expect(moreBtn).toHaveAttribute("aria-expanded", "false");
    await user.click(moreBtn);
    expect(moreBtn).toHaveAttribute("aria-expanded", "true");

    // Set Notes + Waiting on External to verify non-default count when collapsed
    await user.type(within(dialog).getByLabelText(/Step #1 notes/i), "Bring ladder");
    await user.click(within(dialog).getByRole("button", { name: "Waiting on External" }));
    await user.click(moreBtn);
    expect(moreBtn).toHaveTextContent(/More options \(2\)/i);

    // Type Step #1 title, choose Outreach type, and link Delivers -> Skylight Glass Sealed
    await user.type(within(dialog).getByLabelText(/Step #1 title/i), "Get Skylight Quotes");
    await user.selectOptions(within(dialog).getByLabelText(/Step #1 type/i), "outreach");
    await user.click(within(dialog).getByRole("button", { name: /Delivers/i }));

    const deliversPicker = await screen.findByRole("dialog", { name: /Delivers/i });
    // Active deliverable is selectable; canceled is omitted; done is inside collapsed completed section
    expect(within(deliversPicker).queryByText("Canceled Awning")).not.toBeInTheDocument();
    await user.click(
      within(deliversPicker).getByRole("button", { name: /Show already completed items/i }),
    );
    const doneOption = within(deliversPicker).getByRole("button", {
      name: /Roof Inspection Report/i,
    });
    expect(doneOption).toHaveAttribute("aria-disabled", "true");

    // Select active deliverable Skylight Glass Sealed and confirm explicitly
    await user.click(
      within(deliversPicker).getByRole("button", { name: /Skylight Glass Sealed/i }),
    );
    await user.click(within(deliversPicker).getByRole("button", { name: /^Link 1 item$/i }));

    // Outreach + Delivers triggers Switch to Prerequisite suggestion
    expect(within(dialog).getByText(/Switch to Prerequisite/i)).toBeInTheDocument();

    // Add Deliverable Step #2 depending on Step #1 (which currently FULFILLS Skylight Glass Sealed)
    // -> Hold "Skylight Glass Sealed" on Step #2 must be cycle-disabled with tap-to-explain CycleErrorBanner!
    await user.click(within(dialog).getByRole("button", { name: /\+ Add Deliverable/i }));
    await user.type(within(dialog).getByLabelText(/Step #2 title/i), "Flashing Upgrade");
    // Open Step #2 More options on mobile to use After #1
    const moreButtons = within(dialog).getAllByRole("button", { name: /More options/i });
    const step2MoreButton = moreButtons[1];
    expect(step2MoreButton).toBeDefined();
    if (step2MoreButton !== undefined) {
      await user.click(step2MoreButton);
    }
    await user.click(within(dialog).getByRole("button", { name: /After #1/i }));

    const holdDisabledReasonBtn = within(dialog).getByRole("button", {
      name: /Would create loop — tap for details/i,
    });
    await user.click(holdDisabledReasonBtn);
    expect(within(dialog).getByRole("alert")).toHaveTextContent(/circular|loop|precedence/i);

    // Now click Switch to Prerequisite on Step #1 -> converts FULFILLS to Prerequisite for chip
    await user.click(within(dialog).getByRole("button", { name: /Switch to Prerequisite/i }));
    expect(
      within(dialog).getByText(/Prerequisite for: Skylight Glass Sealed/i),
    ).toBeInTheDocument();
  });

  it("handles DiscoveryFulfillsRepairBanner in drawer mode with Layer 4 top inline Undo + silent Hold reconciliation, and cycle-blocked Unlink fallback (AC-10)", async () => {
    mockViewport(true);
    const user = userEvent.setup();
    const ctx = makeCtx("rep");
    let g = createEmptyGraph();
    g = unwrap(
      createTask(
        g,
        { id: "disc_1", title: "Research Countertops", execution_type: "discovery" },
        ctx,
      ),
    ).graph;
    g = unwrap(
      createDeliverable(g, { id: "deliv_counter", title: "Kitchen Countertops" }, ctx),
    ).graph;
    g = unwrap(addFulfills(g, "disc_1", "deliv_counter")).graph;

    const { storage } = createBroadcastMemoryStorage(g);
    render(
      <CasaOpsAppProvider dependencies={{ storage, clock: () => NOW, localDateClock: () => TODAY }}>
        <TestHarness discoveryId="disc_1" onState={() => {}} />
      </CasaOpsAppProvider>,
    );

    await user.click(await screen.findByRole("button", { name: "Expand into Follow-up Work" }));
    const dialog = await screen.findByRole("dialog", { name: /Expand into Follow-up Work/i });

    // Repair banner appears inside drawer
    expect(
      within(dialog).getByText(/linked as a delivery step for "Kitchen Countertops"/i),
    ).toBeInTheDocument();

    // Switch to Prerequisite Link -> renders Layer 4 top inline banner with [Undo] and unlocks Hold toggle
    await user.click(within(dialog).getByRole("button", { name: /Switch to Prerequisite Link/i }));
    await waitFor(() => {
      expect(within(dialog).getByRole("status")).toHaveTextContent(
        /Switched to prerequisite for "Kitchen Countertops"/i,
      );
    });

    // Switch row 1 to Deliverable and check Hold "Kitchen Countertops"
    await user.click(within(dialog).getByRole("tab", { name: "Deliverable" }));
    const holdCheckbox = await within(dialog).findByRole("checkbox", {
      name: /Hold "Kitchen Countertops" until this deliverable is done/i,
    });
    await user.click(holdCheckbox);
    expect(holdCheckbox).toBeChecked();

    // Click in-drawer [Undo] -> restores FULFILLS link, silently strips Hold ID, NO external sync warning!
    await user.click(within(dialog).getByRole("button", { name: /^Undo$/i }));
    await waitFor(() => {
      expect(
        within(dialog).getByRole("button", { name: /Switch to Prerequisite Link/i }),
      ).toBeInTheDocument();
    });
    expect(within(dialog).queryByText(/Updated in another tab/i)).not.toBeInTheDocument();
  });

  it("disables Switch to Prerequisite Link and offers CycleErrorBanner + Unlink fallback when a separate cycle exists (AC-10)", async () => {
    mockViewport(true);
    const user = userEvent.setup();
    const ctx = makeCtx("cyc_rep");
    let g = createEmptyGraph();
    g = unwrap(
      createTask(g, { id: "disc_1", title: "Scope Paint", execution_type: "discovery" }, ctx),
    ).graph;
    g = unwrap(createDeliverable(g, { id: "deliv_wall", title: "Wall Finish" }, ctx)).graph;
    g = unwrap(createTask(g, { id: "task_sib", title: "Prep Primer" }, ctx)).graph;
    g = unwrap(addFulfills(g, "disc_1", "deliv_wall")).graph;
    g = unwrap(addFulfills(g, "task_sib", "deliv_wall")).graph;
    g = unwrap(addDependency(g, "disc_1", "task_sib")).graph;

    const { storage } = createBroadcastMemoryStorage(g);
    const stateRef: { current: HarnessState | null } = { current: null };

    render(
      <CasaOpsAppProvider dependencies={{ storage, clock: () => NOW, localDateClock: () => TODAY }}>
        <TestHarness
          discoveryId="disc_1"
          showDetailRepairBanner
          onState={(s) => {
            stateRef.current = s;
          }}
        />
      </CasaOpsAppProvider>,
    );

    const switchBtn = await screen.findByRole("button", { name: /Switch to Prerequisite Link/i });
    expect(switchBtn).toBeDisabled();
    expect(screen.getByRole("alert")).toBeInTheDocument();

    const unlinkBtn = screen.getByRole("button", { name: /Unlink from Wall Finish/i });
    await user.click(unlinkBtn);

    await waitFor(() => {
      expect(
        stateRef.current?.graph.edges.fulfills.some(
          (e) => e.task_id === "disc_1" && e.deliverable_id === "deliv_wall",
        ),
      ).toBe(false);
    });
  });

  it("hides close-out checkbox when discovery is already done, and lists all blockers + subtasks when disabled (AC-10)", async () => {
    mockViewport(true);
    const user = userEvent.setup();
    const ctx = makeCtx("co");
    let g = createEmptyGraph();
    g = unwrap(
      createTask(
        g,
        { id: "disc_blocked", title: "Research Solar", execution_type: "discovery" },
        ctx,
      ),
    ).graph;
    g = unwrap(createGate(g, { id: "gate_1", title: "Utility Review" }, ctx)).graph;
    g = unwrap(createTask(g, { id: "task_2", title: "Get Roof Load Spec" }, ctx)).graph;
    g = unwrap(createTask(g, { id: "sub_1", title: "Find Past Bills" }, ctx)).graph;
    g = unwrap(addDependency(g, "disc_blocked", "gate_1")).graph;
    g = unwrap(addDependency(g, "disc_blocked", "task_2")).graph;
    g = unwrap(setParent(g, "sub_1", "disc_blocked", ctx)).graph;

    const { storage } = createBroadcastMemoryStorage(g);
    render(
      <CasaOpsAppProvider dependencies={{ storage, clock: () => NOW, localDateClock: () => TODAY }}>
        <TestHarness discoveryId="disc_blocked" onState={() => {}} />
      </CasaOpsAppProvider>,
    );

    await user.click(await screen.findByRole("button", { name: "Expand into Follow-up Work" }));
    const dialog = await screen.findByRole("dialog", { name: /Expand into Follow-up Work/i });
    const checkbox = within(dialog).getByRole("checkbox", {
      name: /Mark "Research Solar" Done on save/i,
    });
    expect(checkbox).toBeDisabled();
    expect(within(dialog).getByText(/1 subtask/i)).toBeInTheDocument();
    expect(within(dialog).getByText(/Utility Review/i)).toBeInTheDocument();
    expect(within(dialog).getByText(/\+1 more/i)).toBeInTheDocument();
  });

  it("reconciles external SNAPSHOT_UPDATED with notices and supports Standalone Draft Rescue when discovery is canceled in another tab (AC-12)", async () => {
    mockViewport(true);
    const user = userEvent.setup();
    const initialGraph = buildRichDiscoveryFixture();
    const { storage, emitExternalSnapshotUpdate } = createBroadcastMemoryStorage(initialGraph);
    const stateRef: { current: HarnessState | null } = { current: null };

    render(
      <CasaOpsAppProvider dependencies={{ storage, clock: () => NOW, localDateClock: () => TODAY }}>
        <TestHarness
          discoveryId="task_disc"
          onState={(s) => {
            stateRef.current = s;
          }}
        />
      </CasaOpsAppProvider>,
    );

    await user.click(await screen.findByRole("button", { name: "Expand into Follow-up Work" }));
    const dialog = await screen.findByRole("dialog", { name: /Expand into Follow-up Work/i });

    // Switch row 1 to Deliverable, type title, and check Hold "Skylight Glass Sealed"
    await user.click(within(dialog).getByRole("tab", { name: "Deliverable" }));
    await user.type(within(dialog).getByLabelText(/Step #1 title/i), "Custom Flashing Kit");
    const holdCheckbox = within(dialog).getByRole("checkbox", {
      name: /Hold "Skylight Glass Sealed" until this deliverable is done/i,
    });
    await user.click(holdCheckbox);
    expect(holdCheckbox).toBeChecked();

    // External tab completes discovery, task_sealant & skylight deliverable -> Skylight becomes ineligible for Hold
    const extCtx = makeCtx("ext");
    let extGraph = unwrap(transitionStatus(initialGraph, "task_disc", "done", extCtx, TODAY)).graph;
    extGraph = unwrap(transitionStatus(extGraph, "task_sealant", "done", extCtx, TODAY)).graph;
    extGraph = unwrap(transitionStatus(extGraph, "deliv_skylight", "done", extCtx, TODAY)).graph;

    await act(async () => {
      await emitExternalSnapshotUpdate(extGraph);
    });

    await waitFor(() => {
      expect(
        within(dialog).getByText(/Updated in another tab:.*Skylight Glass Sealed/i),
      ).toBeInTheDocument();
    });
    expect(
      within(dialog).getByText(/Skylight Glass Sealed — Already completed/i),
    ).toBeInTheDocument();

    // Now external tab cancels the discovery task -> Standalone Draft Rescue banner appears!
    const canceledGraph = unwrap(
      transitionStatus(initialGraph, "task_disc", "canceled", makeCtx("ext2"), TODAY),
    ).graph;
    await act(async () => {
      await emitExternalSnapshotUpdate(canceledGraph);
    });

    await waitFor(() => {
      expect(
        within(dialog).getByText(/"Inspect Skylight Leak" was canceled in another tab/i),
      ).toBeInTheDocument();
    });

    const rescueBtn = within(dialog).getByRole("button", {
      name: /Save 1 Step as Standalone Items/i,
    });
    await user.click(rescueBtn);

    await waitFor(() => {
      expect(
        screen.queryByRole("dialog", { name: /Expand into Follow-up Work/i }),
      ).not.toBeInTheDocument();
    });
    expect(
      Object.values(stateRef.current?.graph.deliverables ?? {}).some(
        (d) => d.title === "Custom Flashing Kit",
      ),
    ).toBe(true);
  });

  it("isolates Layer 5 Escape from Layer 4 and guards dirty-draft close on Layer 4 Escape (AC-12)", async () => {
    mockViewport(true);
    const user = userEvent.setup();
    const initialGraph = buildRichDiscoveryFixture();
    const { storage } = createBroadcastMemoryStorage(initialGraph);

    render(
      <CasaOpsAppProvider dependencies={{ storage, clock: () => NOW, localDateClock: () => TODAY }}>
        <TestHarness discoveryId="task_disc" onState={() => {}} />
      </CasaOpsAppProvider>,
    );

    await user.click(await screen.findByRole("button", { name: "Expand into Follow-up Work" }));
    const dialog = await screen.findByRole("dialog", { name: /Expand into Follow-up Work/i });

    await user.type(within(dialog).getByLabelText(/Step #1 title/i), "Order Gaskets");

    // Open Layer 5 Delivers picker and press Escape -> closes ONLY Layer 5, Layer 4 stays open!
    await user.click(within(dialog).getByRole("button", { name: /Delivers/i }));
    expect(await screen.findByRole("dialog", { name: /Delivers/i })).toBeInTheDocument();

    fireEvent.keyDown(window, { key: "Escape" });
    await waitFor(() => {
      expect(screen.queryByRole("dialog", { name: /Delivers/i })).not.toBeInTheDocument();
    });
    expect(screen.getByRole("dialog", { name: /Expand into Follow-up Work/i })).toBeInTheDocument();

    // Now press Escape on Layer 4 with dirty draft -> triggers Discard Confirmation instead of closing immediately
    fireEvent.keyDown(window, { key: "Escape" });
    expect(await screen.findByRole("alertdialog")).toHaveTextContent(/Discard/i);
    await user.click(screen.getByRole("button", { name: /Discard Draft/i }));

    await waitFor(() => {
      expect(
        screen.queryByRole("dialog", { name: /Expand into Follow-up Work/i }),
      ).not.toBeInTheDocument();
    });
  });

  it("hides close-out checkbox on already-done discovery, validates blank extra rows, and supports After/Space/Bundle/Date/Contact edit controls (AC-9, AC-10)", async () => {
    mockViewport(true);
    const user = userEvent.setup();
    const ctx = makeCtx("done_disc");
    const base = buildRichDiscoveryFixture();
    const doneGraph = unwrap(transitionStatus(base, "task_disc", "done", ctx, TODAY)).graph;
    const { storage } = createBroadcastMemoryStorage(doneGraph);
    const stateRef: { current: HarnessState | null } = { current: null };

    render(
      <CasaOpsAppProvider dependencies={{ storage, clock: () => NOW, localDateClock: () => TODAY }}>
        <TestHarness
          discoveryId="task_disc"
          onState={(s) => {
            stateRef.current = s;
          }}
        />
      </CasaOpsAppProvider>,
    );

    await user.click(await screen.findByRole("button", { name: "Expand into Follow-up Work" }));
    const dialog = await screen.findByRole("dialog", { name: /Expand into Follow-up Work/i });

    // Already done -> checkbox hidden, calm note shown
    expect(
      within(dialog).queryByRole("checkbox", { name: /Mark "Inspect Skylight Leak" Done/i }),
    ).not.toBeInTheDocument();
    expect(
      within(dialog).getByText(
        /"Inspect Skylight Leak" is already Done — new items will link as follow-ups\./i,
      ),
    ).toBeInTheDocument();

    // Fill Step #1 and test Check-In Date (+2d / Clear), Space picker, Bundle picker, and tap-to-edit staged contact
    await user.type(within(dialog).getByLabelText(/Step #1 title/i), "Confirm Flashing Delivery");
    await user.click(within(dialog).getByRole("button", { name: "Waiting on External" }));
    await user.click(within(dialog).getByRole("button", { name: "+2d" }));
    expect(within(dialog).getByLabelText(/Step #1 check-in date/i)).toHaveValue("2026-06-17");
    await user.click(within(dialog).getByRole("button", { name: "+1w" }));
    expect(within(dialog).getByLabelText(/Step #1 check-in date/i)).toHaveValue("2026-06-22");
    await user.click(within(dialog).getByRole("button", { name: "Clear" }));
    expect(within(dialog).getByLabelText(/Step #1 check-in date/i)).toHaveValue("");

    // Space & Bundle pickers (including Layer 5 dirty Escape guard & clean close isolation)
    await user.click(within(dialog).getByRole("button", { name: "+ Space" }));
    const spaceSheet = await screen.findByRole("dialog", { name: "Select Spaces" });
    await user.click(within(spaceSheet).getByRole("button", { name: "Hall Bathroom" }));
    // Pressing Escape when dirty opens Link 1 item? / Discard guard without silently saving or closing Layer 4
    fireEvent.keyDown(window, { key: "Escape" });
    const spacePrompt = within(spaceSheet).getByRole("alertdialog", {
      name: /unsaved selections/i,
    });
    await user.click(within(spacePrompt).getByRole("button", { name: /^Link 1 item$/i }));
    await waitFor(() => {
      expect(screen.queryByRole("dialog", { name: "Select Spaces" })).not.toBeInTheDocument();
    });
    expect(within(dialog).getByText("Space: Hall Bathroom")).toBeInTheDocument();

    await user.click(within(dialog).getByRole("button", { name: "+ Bundle" }));
    const bundleSheet = await screen.findByRole("dialog", { name: "Select Bundles" });
    await user.click(within(bundleSheet).getByRole("button", { name: "Close picker" }));

    // Stage and tap-to-edit a new contact
    await user.click(within(dialog).getByRole("button", { name: "+ Contact" }));
    const contactSheet = await screen.findByRole("dialog", { name: "Select Contact" });
    await user.click(within(contactSheet).getByRole("button", { name: /\+ New Contact/i }));
    await user.type(screen.getByLabelText(/Name/i), "Morgan Kim");
    await user.click(screen.getByRole("button", { name: /Add to Step #1/i }));
    await user.click(within(dialog).getByRole("button", { name: "New: Morgan Kim" }));
    const editNameInput = screen.getByLabelText(/Name/i);
    await user.clear(editNameInput);
    await user.type(editNameInput, "Morgan K.");
    await user.click(screen.getByRole("button", { name: "Save Contact" }));
    expect(within(dialog).getByText("New: Morgan K.")).toBeInTheDocument();

    // Add a blank Step #2 and try to Save -> highlights blank row instead of silently dropping it
    await user.click(within(dialog).getByRole("button", { name: "+ Add Task" }));
    await user.click(within(dialog).getByRole("button", { name: /Save 1 Follow-up Item/i }));
    expect(
      within(dialog).getByText(/Step title is required \(or remove this step\)\./i),
    ).toBeInTheDocument();

    // Fill Step #2 and wire After… via More dependencies picker
    await user.type(within(dialog).getByLabelText(/Step #2 title/i), "Install Flashing");
    await user.click(within(dialog).getByRole("button", { name: "More dependencies…" }));
    const afterPicker = await screen.findByRole("dialog", { name: /After \(Dependencies\)/i });
    await user.click(
      within(afterPicker).getByRole("button", { name: /Confirm Flashing Delivery/i }),
    );
    await user.click(within(afterPicker).getByRole("button", { name: /^Link 1 item$/i }));
    expect(within(dialog).getByText("After: Confirm Flashing Delivery")).toBeInTheDocument();

    // Save 2 follow-up items cleanly (mark_discovery_done: false)
    await user.click(within(dialog).getByRole("button", { name: /Save 2 Follow-up Items/i }));
    await waitFor(() => {
      expect(
        screen.queryByRole("dialog", { name: /Expand into Follow-up Work/i }),
      ).not.toBeInTheDocument();
    });
    expect(
      Object.values(stateRef.current?.graph.tasks ?? {}).some(
        (t) => t.title === "Install Flashing",
      ),
    ).toBe(true);
    expect(
      Object.values(stateRef.current?.graph.contacts ?? {}).some((c) => c.name === "Morgan K."),
    ).toBe(true);
  });
});

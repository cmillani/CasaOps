import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  addAdvances,
  addHasContact,
  type CasaOpsGraph,
  createContact,
  createDeliverable,
  createEmptyGraph,
  createGate,
  createSnapshotEnvelope,
  createSpace,
  createTask,
  type IsoDate,
  type MutationContext,
} from "../domain";
import {
  type CasaOpsPayloadSummary,
  createCasaOpsMemoryStorage,
  type StorageAdapter,
} from "../storage";

vi.mock("./pwa/usePwaUpdate", () => ({
  usePwaUpdate: () => ({
    needRefresh: false,
    offlineReady: false,
    applyUpdate: vi.fn(),
    dismiss: vi.fn(),
  }),
}));

import { App } from "./App";

const BASE_NOW = "2026-04-10T10:00:00.000Z";
const BASE_TODAY: IsoDate = "2026-04-10";

function createMutationCtx(prefix = "qct"): MutationContext {
  let seq = 0;
  return {
    now: BASE_NOW,
    nextId: () => `${prefix}_${++seq}`,
  };
}

function unwrap<T>(
  result:
    | { readonly ok: true; readonly value: T }
    | { readonly ok: false; readonly error: unknown },
): T {
  if (!result.ok) {
    throw new Error(`Unexpected domain error: ${JSON.stringify(result.error)}`);
  }
  return result.value;
}

async function seedStorage(
  storage: StorageAdapter<CasaOpsGraph, CasaOpsPayloadSummary>,
  graph: CasaOpsGraph,
): Promise<void> {
  const res = await storage.save(createSnapshotEnvelope(graph, BASE_NOW), {
    expected_revision: 0,
    now: BASE_NOW,
  });
  if (!res.ok) {
    throw new Error(`Failed to seed storage: ${res.error.message}`);
  }
}

function mockDesktopViewport(): void {
  Object.defineProperty(window, "matchMedia", {
    writable: true,
    configurable: true,
    value: vi.fn().mockImplementation((query: string) => ({
      matches: query === "(min-width: 768px)",
      media: query,
      onchange: null,
      addListener: vi.fn(),
      removeListener: vi.fn(),
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
      dispatchEvent: vi.fn(),
    })),
  });
}

function queryRefinementBar(): HTMLElement | null {
  const candidates = screen.queryAllByRole("status");
  return candidates.find((el) => el.getAttribute("aria-live") === "polite") ?? null;
}

async function findRefinementBar(): Promise<HTMLElement> {
  return waitFor(() => {
    const bar = queryRefinementBar();
    if (bar === null) {
      throw new Error("RefinementBar not mounted");
    }
    return bar;
  });
}

const realSetTimeout = globalThis.setTimeout.bind(globalThis);

/**
 * Yields to the real event loop (without advancing Vitest fake timers) until
 * `predicate()` holds, so real WebCrypto SHA-256 checksums inside storage saves
 * settle deterministically under CPU load.
 */
async function flushUntil(predicate: () => boolean, maxAttempts = 100): Promise<void> {
  for (let attempt = 0; attempt < maxAttempts && !predicate(); attempt += 1) {
    await act(async () => {
      await new Promise<void>((resolve) => {
        realSetTimeout(resolve, 10);
      });
    });
  }
}

describe("Quick Capture, Operational Parity, Timeline & Discovery Expansion integration (#13)", () => {
  beforeEach(() => {
    window.sessionStorage.clear();
    window.localStorage.clear();
    window.history.replaceState(null, "", "#/focus/do-now");
    mockDesktopViewport();
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it("Journey 1 (AC-1, AC-3, AC-4): Contextual Quick Capture from Focus -> Waiting + inline + New Contact atomic save + RefinementBar Undo", async () => {
    const user = userEvent.setup();
    const ctx = createMutationCtx("j1");
    let graph = createEmptyGraph();
    graph = unwrap(createSpace(graph, { title: "Laundry Room" }, ctx)).graph;

    const storage = createCasaOpsMemoryStorage({
      clock: () => BASE_NOW,
      localDateClock: () => BASE_TODAY,
    });
    await seedStorage(storage, graph);

    render(
      <App
        dependencies={{
          storage,
          clock: () => BASE_NOW,
          localDateClock: () => BASE_TODAY,
          refinementAutoDismissMs: 60_000,
        }}
      />,
    );

    // Navigate to Focus -> Waiting so + Capture inherits Waiting on External
    await user.click(await screen.findByRole("tab", { name: /waiting/i }));
    await user.click(screen.getByRole("button", { name: /capture/i }));

    const captureDialog = await screen.findByRole("dialog", { name: /quick capture/i });
    expect(
      within(captureDialog).getByRole("button", { name: /waiting on external/i }),
    ).toHaveAttribute("aria-pressed", "true");

    // Fill title and create inline + New Contact inside Layer 5 picker
    await user.type(within(captureDialog).getByLabelText(/^Title/i), "Confirm vent duct quote");
    await user.click(within(captureDialog).getByRole("button", { name: /^Contact$/i }));

    const contactPicker = await screen.findByRole("dialog", { name: /select contacts/i });
    await user.click(within(contactPicker).getByRole("button", { name: /\+ new contact/i }));

    await user.type(screen.getByLabelText(/^Name/i), "Casey Morales");
    await user.type(screen.getByLabelText(/role \/ trade/i), "HVAC Estimator");
    await user.click(screen.getByRole("button", { name: /^Add to Task$/i }));

    // Close Layer 5 contact picker back to Quick Capture
    const doneBtn = screen.queryByRole("button", { name: /^Done$/i });
    if (doneBtn !== null) {
      await user.click(doneBtn);
    }

    // Staged contact chip appears on Quick Capture without touching storage yet
    expect(within(captureDialog).getByText(/New: Casey Morales/i)).toBeInTheDocument();
    const preSave = await storage.load();
    expect(preSave.ok && Object.keys(preSave.value.snapshot?.payload.contacts ?? {})).toHaveLength(
      0,
    );

    // Atomic Save creates both Task and Contact + HAS_CONTACT edge
    await user.click(within(captureDialog).getByRole("button", { name: /^Save$/i }));

    await waitFor(() => {
      expect(screen.queryByRole("dialog", { name: /quick capture/i })).not.toBeInTheDocument();
    });

    const saved = await storage.load();
    expect(saved.ok).toBe(true);
    if (saved.ok && saved.value.snapshot !== null) {
      const payload = saved.value.snapshot.payload;
      expect(Object.values(payload.tasks).some((t) => t.title === "Confirm vent duct quote")).toBe(
        true,
      );
      expect(Object.values(payload.contacts).some((c) => c.name === "Casey Morales")).toBe(true);
      expect(payload.edges.has_contact).toHaveLength(1);
    }

    // RefinementBar displays Added summary with [Undo]; clicking [Undo] reverts both Task and Contact atomically
    const statusBar = await findRefinementBar();
    expect(statusBar).toHaveTextContent(/Confirm vent duct quote/i);
    await user.click(within(statusBar).getByRole("button", { name: /undo/i }));

    await waitFor(async () => {
      const reverted = await storage.load();
      expect(reverted.ok).toBe(true);
      if (reverted.ok && reverted.value.snapshot !== null) {
        expect(Object.keys(reverted.value.snapshot.payload.tasks)).toHaveLength(0);
        expect(Object.keys(reverted.value.snapshot.payload.contacts)).toHaveLength(0);
      }
    });

    storage.close();
  });

  it("Journey 2 (AC-7): Activity Timeline note post + RefinementBar Undo restores undone text into focused composer", async () => {
    const user = userEvent.setup();
    const ctx = createMutationCtx("j2");
    let graph = createEmptyGraph();
    const taskRes = unwrap(
      createTask(graph, { title: "Inspect Attic Insulation", execution_type: "diy" }, ctx),
    );
    graph = taskRes.graph;

    const storage = createCasaOpsMemoryStorage({
      clock: () => BASE_NOW,
      localDateClock: () => BASE_TODAY,
    });
    await seedStorage(storage, graph);

    render(
      <App
        dependencies={{
          storage,
          clock: () => BASE_NOW,
          localDateClock: () => BASE_TODAY,
          refinementAutoDismissMs: 60_000,
        }}
      />,
    );

    // Open Task Detail drawer
    await user.click(await screen.findByText("Inspect Attic Insulation"));
    const drawer = await screen.findByRole("dialog", { name: /Inspect Attic Insulation/i });

    const composer = within(drawer).getByLabelText(
      /add activity note for inspect attic insulation/i,
    );
    await user.type(composer, "Measured R-30 batts above hallway");
    await user.click(within(drawer).getByRole("button", { name: /^Post$/i }));

    expect(
      await within(drawer).findByText("Measured R-30 batts above hallway"),
    ).toBeInTheDocument();
    expect(composer).toHaveValue("");

    // Click [Undo] on RefinementBar -> removes note and restores draft text back into focused composer
    const statusBar = await findRefinementBar();
    await user.click(within(statusBar).getByRole("button", { name: /undo/i }));

    await waitFor(() => {
      expect(
        within(drawer).queryByText("Measured R-30 batts above hallway", { selector: "p" }),
      ).not.toBeInTheDocument();
      expect(composer).toHaveValue("Measured R-30 batts above hallway");
      expect(document.activeElement).toBe(composer);
    });

    storage.close();
  });

  it("Journey 3 (AC-6): Detail operational parity (Task Start/Turn + dual Undo, Gate Unlock Early + cleanup banner, Contact inline Turn toggle with 4000ms No-Teleport Row Hold)", async () => {
    const user = userEvent.setup();
    const ctx = createMutationCtx("j3");
    let graph = createEmptyGraph();

    const contactRes = unwrap(
      createContact(
        graph,
        { name: "Taylor Brooks", role_or_trade: "General Contractor", phone: "+15550101234" },
        ctx,
      ),
    );
    graph = contactRes.graph;

    const taskRes = unwrap(
      createTask(
        graph,
        {
          title: "Send Cabinet Spec Sheet",
          execution_type: "outreach",
          ball_in_court: "me",
        },
        ctx,
      ),
    );
    graph = taskRes.graph;
    graph = unwrap(addHasContact(graph, taskRes.entity.id, contactRes.entity.id, null)).graph;

    const gateRes = unwrap(
      createGate(
        graph,
        {
          title: "Permit Counter Window",
          unlock_date: "2026-04-20",
          ball_in_court: "none",
        },
        ctx,
      ),
    );
    graph = gateRes.graph;

    const advTaskRes = unwrap(
      createTask(graph, { title: "Follow up with permit desk", execution_type: "outreach" }, ctx),
    );
    graph = advTaskRes.graph;
    graph = unwrap(addAdvances(graph, advTaskRes.entity.id, gateRes.entity.id)).graph;

    const storage = createCasaOpsMemoryStorage({
      clock: () => BASE_NOW,
      localDateClock: () => BASE_TODAY,
    });
    await seedStorage(storage, graph);

    render(
      <App
        dependencies={{
          storage,
          clock: () => BASE_NOW,
          localDateClock: () => BASE_TODAY,
          refinementAutoDismissMs: 60_000,
        }}
      />,
    );

    // 1. Task Detail: 1-tap Start -> Back to To Do, then Turn flip + inline [+ Note] + dual Undo ([Undo Note] then [Undo Flip])
    await user.click(await screen.findByText("Send Cabinet Spec Sheet"));
    const taskDrawer = await screen.findByRole("dialog", { name: /Send Cabinet Spec Sheet/i });

    await user.click(within(taskDrawer).getByRole("button", { name: /^Start$/i }));
    expect(
      await within(taskDrawer).findByRole("button", { name: /^Back to To Do$/i }),
    ).toBeInTheDocument();

    const turnGroup = within(taskDrawer).getByRole("group", { name: /^Turn$/i });
    await user.click(within(turnGroup).getByRole("button", { name: /Waiting on External/i }));

    // Post inline note via RefinementBar -> triggers dual Undo ([Undo Note] + [Undo Flip])
    const bar = await findRefinementBar();
    await user.click(within(bar).getByRole("button", { name: /\+ note/i }));
    const inlineInput = within(bar).getByLabelText(/add a note/i);
    await user.type(inlineInput, "Sent PDF via email");
    await user.click(within(bar).getByRole("button", { name: /^Save$/i }));

    const undoNoteBtn = await within(bar).findByRole("button", { name: /^Undo Note$/i });
    const undoFlipBtn = within(bar).getByRole("button", { name: /^Undo Flip$/i });
    expect(undoFlipBtn).toBeInTheDocument();

    // [Undo Note] reverts only the note and reopens focused input prefilled with undone text, keeping Turn = external!
    await user.click(undoNoteBtn);
    const restoredInput = await within(bar).findByLabelText(/add a note/i);
    expect(restoredInput).toHaveValue("Sent PDF via email");
    await waitFor(() => {
      expect(document.activeElement).toBe(restoredInput);
    });

    // Cancel inline note and close Task drawer
    await user.click(within(bar).getByRole("button", { name: /^Cancel$/i }));
    await user.click(within(taskDrawer).getByRole("button", { name: /close drawer/i }));

    // 2. Gate Detail: Unlock Early calm subtitle -> Unlock Early -> persistent cleanup banner with Mark Done
    await user.click(screen.getByRole("button", { name: /^Explore$/i }));
    const gatesLink = screen.getByRole("link", { name: /Gates/i });
    await user.click(gatesLink);
    await user.click(await screen.findByText("Permit Counter Window"));

    const gateDrawer = await screen.findByRole("dialog", { name: /Permit Counter Window/i });
    expect(
      within(gateDrawer).getByText(/Scheduled for Apr 20 — you can unlock early/i),
    ).toBeInTheDocument();

    await user.click(within(gateDrawer).getByRole("button", { name: /^Unlock Early$/i }));

    const cleanupRegion = await within(gateDrawer).findByRole("region", {
      name: /open advancing actions cleanup/i,
    });
    expect(cleanupRegion).toHaveTextContent(
      /This gate is unlocked — 1 action pushing this gate is still open/i,
    );
    await user.click(within(cleanupRegion).getByRole("button", { name: /^Mark Done$/i }));

    await waitFor(() => {
      expect(
        within(gateDrawer).queryByRole("region", { name: /open advancing actions cleanup/i }),
      ).not.toBeInTheDocument();
    });
    await user.click(within(gateDrawer).getByRole("button", { name: /close drawer/i }));

    // 3. Contact Detail: inline Turn toggle with 4000ms No-Teleport Row Hold
    await user.click(screen.getByRole("link", { name: /Contacts/i }));
    await user.click(await screen.findByText("Taylor Brooks"));
    const contactDrawer = await screen.findByRole("dialog", { name: /Taylor Brooks/i });

    // Send Cabinet Spec Sheet is currently in Waiting on Them (external)
    expect(
      within(contactDrawer).getByRole("heading", { name: /Waiting on Them \(1\)/i }),
    ).toBeInTheDocument();

    vi.useFakeTimers({ shouldAdvanceTime: false });
    const myTurnBtn = within(contactDrawer).getByRole("button", { name: /^My Turn$/i });
    fireEvent.click(myTurnBtn);
    await flushUntil(() => within(contactDrawer).queryByText(/Moved to My Turn/i) !== null);

    // Held in Waiting on Them for 4000ms with "Moved to My Turn" badge (no teleport!)
    expect(within(contactDrawer).getByText(/Moved to My Turn/i)).toBeInTheDocument();
    expect(
      within(contactDrawer).getByRole("heading", { name: /Waiting on Them \(1\)/i }),
    ).toBeInTheDocument();

    act(() => {
      vi.advanceTimersByTime(4000);
    });

    expect(within(contactDrawer).queryByText(/Moved to My Turn/i)).not.toBeInTheDocument();
    expect(
      within(contactDrawer).getByRole("heading", { name: /My Turn \(1\)/i }),
    ).toBeInTheDocument();

    vi.useRealTimers();
    storage.close();
  });

  it("Journey 4 (AC-9, AC-10): Discovery Expansion from DoNowSegment (Expand) & Task Detail (Expand into Follow-up Work) + atomic commit + Undo", async () => {
    const user = userEvent.setup();
    const ctx = createMutationCtx("j4");
    let graph = createEmptyGraph();

    const delivRes = unwrap(createDeliverable(graph, { title: "Backyard Lighting" }, ctx));
    graph = delivRes.graph;

    const discRes = unwrap(
      createTask(
        graph,
        { title: "Research low-voltage transformers", execution_type: "discovery" },
        ctx,
      ),
    );
    graph = discRes.graph;

    const storage = createCasaOpsMemoryStorage({
      clock: () => BASE_NOW,
      localDateClock: () => BASE_TODAY,
    });
    await seedStorage(storage, graph);

    render(
      <App
        dependencies={{
          storage,
          clock: () => BASE_NOW,
          localDateClock: () => BASE_TODAY,
          refinementAutoDismissMs: 60_000,
        }}
      />,
    );

    // 1. Entry point from DoNowSegment: Expand quick action opens DiscoveryExpansionDrawer
    await user.click(await screen.findByRole("button", { name: /^Expand$/i }));
    const expandDialog = await screen.findByRole("dialog", { name: /expand into follow-up work/i });
    expect(expandDialog).toBeInTheDocument();

    // Close via Escape to test entry point 2 from Task Detail
    await user.keyboard("{Escape}");
    await waitFor(() => {
      expect(
        screen.queryByRole("dialog", { name: /expand into follow-up work/i }),
      ).not.toBeInTheDocument();
    });

    // 2. Entry point from Task Detail: Expand into Follow-up Work
    await user.click(screen.getByText("Research low-voltage transformers"));
    const detailDrawer = await screen.findByRole("dialog", {
      name: /Research low-voltage transformers/i,
    });
    await user.click(
      within(detailDrawer).getByRole("button", { name: /expand into follow-up work/i }),
    );

    const expansionDialog = await screen.findByRole("dialog", {
      name: /expand into follow-up work/i,
    });

    // Enter a follow-up step and commit atomically
    const stepInput = within(expansionDialog).getByLabelText(/step #1 title/i);
    await user.type(stepInput, "Order 300W stainless transformer");
    await user.click(
      within(expansionDialog).getByRole("button", { name: /save 1 item & mark done/i }),
    );

    await waitFor(() => {
      expect(
        screen.queryByRole("dialog", { name: /expand into follow-up work/i }),
      ).not.toBeInTheDocument();
    });

    // Verify follow-up task persisted and RefinementBar Undo reverts atomic batch
    const postCommit = await storage.load();
    expect(postCommit.ok).toBe(true);
    if (postCommit.ok && postCommit.value.snapshot !== null) {
      expect(
        Object.values(postCommit.value.snapshot.payload.tasks).some(
          (t) => t.title === "Order 300W stainless transformer",
        ),
      ).toBe(true);
    }

    const bar = await findRefinementBar();
    await user.click(within(bar).getByRole("button", { name: /undo/i }));

    await waitFor(async () => {
      const reverted = await storage.load();
      expect(reverted.ok).toBe(true);
      if (reverted.ok && reverted.value.snapshot !== null) {
        expect(
          Object.values(reverted.value.snapshot.payload.tasks).some(
            (t) => t.title === "Order 300W stainless transformer",
          ),
        ).toBe(false);
      }
    });

    storage.close();
  });

  it("Journey 5 (AC-3): Layer 2/3/4/5 stacking — RefinementBar hides & pauses timer while Layer 4 is open, reappears on close, and Escape only closes top-most layer", async () => {
    const ctx = createMutationCtx("j5");
    let graph = createEmptyGraph();
    const taskRes = unwrap(
      createTask(graph, { title: "Check Attic Hatch Seal", execution_type: "diy" }, ctx),
    );
    graph = taskRes.graph;

    const storage = createCasaOpsMemoryStorage({
      clock: () => BASE_NOW,
      localDateClock: () => BASE_TODAY,
    });
    await seedStorage(storage, graph);

    render(
      <App
        dependencies={{
          storage,
          clock: () => BASE_NOW,
          localDateClock: () => BASE_TODAY,
          refinementAutoDismissMs: 5000,
        }}
      />,
    );

    // Wait for task to load, then open Layer 2 EntityInspectionDrawer
    const taskTitle = await screen.findByText("Check Attic Hatch Seal");
    fireEvent.click(taskTitle);
    const layer2Drawer = await screen.findByRole("dialog", { name: /Check Attic Hatch Seal/i });

    // Trigger Layer 3 RefinementBar via 1-tap Start inside Layer 2 drawer
    vi.useFakeTimers({ shouldAdvanceTime: false });
    fireEvent.click(within(layer2Drawer).getByRole("button", { name: /^Start$/i }));
    await flushUntil(() => queryRefinementBar() !== null);

    expect(queryRefinementBar()).not.toBeNull();
    expect(layer2Drawer.innerHTML).toContain("bodyWithRefinement");

    // Open Layer 4 QuickCaptureDrawer from Layer 2 (+ Add Subtask)
    act(() => {
      fireEvent.click(within(layer2Drawer).getByRole("button", { name: /\+ Add Subtask/i }));
    });
    const captureDialog = screen.getByRole("dialog", { name: /quick capture/i });
    expect(captureDialog).toBeInTheDocument();

    // Layer 3 RefinementBar MUST hide and pause its 5000ms timer while Layer 4 is open
    expect(queryRefinementBar()).toBeNull();
    act(() => {
      vi.advanceTimersByTime(10_000);
    });

    // Open Layer 5 Contact Picker inside Layer 4 QuickCaptureDrawer
    act(() => {
      fireEvent.click(within(captureDialog).getByRole("button", { name: /^Contact$/i }));
    });
    expect(screen.getByRole("dialog", { name: /select contacts/i })).toBeInTheDocument();

    // Escape #1 closes ONLY Layer 5 picker; Layer 4 and Layer 2 remain open
    act(() => {
      fireEvent.keyDown(window, { key: "Escape" });
    });
    expect(screen.queryByRole("dialog", { name: /select contacts/i })).not.toBeInTheDocument();
    expect(screen.getByRole("dialog", { name: /quick capture/i })).toBeInTheDocument();
    expect(screen.getByRole("dialog", { name: /Check Attic Hatch Seal/i })).toBeInTheDocument();

    // Escape #2 closes ONLY Layer 4 QuickCaptureDrawer; Layer 2 remains open and Layer 3 RefinementBar reappears!
    act(() => {
      fireEvent.keyDown(window, { key: "Escape" });
    });
    expect(screen.queryByRole("dialog", { name: /quick capture/i })).not.toBeInTheDocument();
    expect(screen.getByRole("dialog", { name: /Check Attic Hatch Seal/i })).toBeInTheDocument();
    expect(queryRefinementBar()).not.toBeNull();

    // Escape #3 closes Layer 2 drawer (yielding to nothing above it)
    act(() => {
      fireEvent.keyDown(window, { key: "Escape" });
    });
    expect(
      screen.queryByRole("dialog", { name: /Check Attic Hatch Seal/i }),
    ).not.toBeInTheDocument();

    // Resumed Layer 3 timer dismisses after 5000ms idle
    act(() => {
      vi.advanceTimersByTime(5000);
    });
    expect(queryRefinementBar()).toBeNull();

    vi.useRealTimers();
    storage.close();
  });
});

import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  addFulfills,
  addHasContact,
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
  err,
  formatSnapshotForExport,
  type IsoDate,
  type MutationContext,
} from "../domain";
import {
  type CasaOpsPayloadSummary,
  createCasaOpsMemoryStorage,
  type StorageAdapter,
  type StorageError,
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

const BASE_NOW = "2026-04-09T10:00:00.000Z";
const BASE_TODAY: IsoDate = "2026-04-09";

function createMutationCtx(seedPrefix = "e2e"): MutationContext {
  let seq = 0;
  return {
    now: BASE_NOW,
    nextId: () => `${seedPrefix}_${++seq}`,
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

function mockMatchMedia(isDesktop: boolean): void {
  Object.defineProperty(window, "matchMedia", {
    writable: true,
    configurable: true,
    value: vi.fn().mockImplementation((query: string) => ({
      matches: isDesktop && query === "(min-width: 768px)",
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

describe("Operational Queues UI end-to-end integration", () => {
  beforeEach(() => {
    window.sessionStorage.clear();
    window.localStorage.clear();
    window.history.replaceState(null, "", "#/focus/do-now");
    mockMatchMedia(true);
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("Journey 1 (AC-1, AC-2, AC-3, AC-6, AC-12): Empty State -> Load Sample Household -> segment switching & live badges", async () => {
    const user = userEvent.setup();
    const storage = createCasaOpsMemoryStorage({
      clock: () => BASE_NOW,
      localDateClock: () => BASE_TODAY,
    });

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

    // Honest empty onboarding state
    const loadSampleBtn = await screen.findByRole("button", { name: /load sample household/i });
    expect(screen.getByRole("button", { name: /capture first item/i })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: /import json backup/i })).toBeInTheDocument();

    // Verify QuickCaptureDrawer works from empty state
    await user.click(screen.getByRole("button", { name: /capture first item/i }));
    const captureDialog = screen.getByRole("dialog", { name: /quick capture/i });
    expect(within(captureDialog).getByRole("tab", { name: /^task$/i })).toBeInTheDocument();
    await user.click(within(captureDialog).getByRole("button", { name: /close quick capture/i }));

    // Load sample household
    await user.click(loadSampleBtn);

    // Demo banner and Focus segment tabs with live badges appear
    await waitFor(() => {
      expect(screen.getByText(/sample household \(demo\)/i)).toBeInTheDocument();
    });

    const tablist = screen.getByRole("tablist", { name: /focus queues/i });
    const doNowTab = within(tablist).getByRole("tab", { name: /do now/i });
    const waitingTab = within(tablist).getByRole("tab", { name: /waiting/i });
    const blockedTab = within(tablist).getByRole("tab", { name: /blocked (?:&|and) parked/i });

    expect(doNowTab).toHaveAttribute("aria-selected", "true");
    // Sample household includes overdue waiting items and deferred conflict items
    expect(waitingTab.textContent).toMatch(/overdue/i);
    expect(blockedTab.textContent).toMatch(/conflict/i);

    // Switch to Waiting segment
    await user.click(waitingTab);
    expect(waitingTab).toHaveAttribute("aria-selected", "true");
    expect(window.location.hash).toBe("#/focus/waiting");
    expect(screen.getByText(/waiting on third parties/i)).toBeInTheDocument();

    // Switch to Blocked & Parked segment
    await user.click(blockedTab);
    expect(blockedTab).toHaveAttribute("aria-selected", "true");
    expect(window.location.hash).toBe("#/focus/blocked");
    expect(screen.getByText(/paused \(deferred\)/i)).toBeInTheDocument();

    // Switch back to Do Now
    await user.click(doNowTab);
    expect(window.location.hash).toBe("#/focus/do-now");

    storage.close();
  });

  it("Journey 2 (AC-4): Contextual filtering + sessionStorage persistence across remount + Clear all preserving sort mode", async () => {
    const user = userEvent.setup();
    const ctx = createMutationCtx("j2");
    let graph = createEmptyGraph();

    const p0Task = unwrap(
      createTask(
        graph,
        { title: "Urgent Panel Inspection", priority: "P0", execution_type: "diy" },
        ctx,
      ),
    );
    graph = p0Task.graph;

    const p2Task = unwrap(
      createTask(
        graph,
        { title: "Order Patio Chairs", priority: "P2", execution_type: "purchase" },
        ctx,
      ),
    );
    graph = p2Task.graph;

    const storage = createCasaOpsMemoryStorage({
      clock: () => BASE_NOW,
      localDateClock: () => BASE_TODAY,
    });
    await seedStorage(storage, graph);

    const { unmount } = render(
      <App
        dependencies={{
          storage,
          clock: () => BASE_NOW,
          localDateClock: () => BASE_TODAY,
        }}
      />,
    );

    await screen.findByText("Urgent Panel Inspection");
    expect(screen.getByText("Order Patio Chairs")).toBeInTheDocument();

    // Change sort mode to Most Unlocks First
    const sortButton = screen.getByRole("button", { name: /most unlocks/i });
    await user.click(sortButton);
    expect(sortButton).toHaveAttribute("aria-pressed", "true");

    // Apply execution type filter ("DIY")
    const diyChip = screen.getByRole("button", { name: /^diy$/i });
    await user.click(diyChip);

    expect(screen.getByText("Urgent Panel Inspection")).toBeInTheDocument();
    expect(screen.queryByText("Order Patio Chairs")).not.toBeInTheDocument();

    // Unmount and remount App — filters and sort mode must persist via sessionStorage
    unmount();

    render(
      <App
        dependencies={{
          storage,
          clock: () => BASE_NOW,
          localDateClock: () => BASE_TODAY,
        }}
      />,
    );

    await screen.findByText("Urgent Panel Inspection");
    expect(screen.queryByText("Order Patio Chairs")).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: /most unlocks/i })).toHaveAttribute(
      "aria-pressed",
      "true",
    );

    // Click Clear all -> restores all items while preserving Most Unlocks First sort mode
    await user.click(screen.getByRole("button", { name: /clear all/i }));

    expect(screen.getByText("Urgent Panel Inspection")).toBeInTheDocument();
    expect(screen.getByText("Order Patio Chairs")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: /most unlocks/i })).toHaveAttribute(
      "aria-pressed",
      "true",
    );

    storage.close();
  });

  it("Journey 3 (AC-7): 1-tap Hand Off -> RefinementBar [+2d] -> [+ Note] -> [Undo] restoring pre-Hand-Off state", async () => {
    const user = userEvent.setup();
    const ctx = createMutationCtx("j3");
    let graph = createEmptyGraph();

    const taskRes = unwrap(
      createTask(
        graph,
        {
          title: "Request Roof Leak Quote",
          priority: "P1",
          execution_type: "outreach",
          ball_in_court: "me",
        },
        ctx,
      ),
    );
    graph = taskRes.graph;
    const taskId = taskRes.entity.id;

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

    await screen.findByText("Request Roof Leak Quote");

    // 1-tap Hand Off
    await user.click(screen.getByRole("button", { name: /hand off/i }));

    // Refinement bar appears with [+2d], [+ Note], and [Undo]
    const plus2dButton = await screen.findByRole("button", { name: /\+2d/i });
    expect(screen.queryByText("Request Roof Leak Quote")).not.toBeInTheDocument();

    // Tap [+2d] to set follow-up date (2026-04-11)
    await user.click(plus2dButton);
    await waitFor(async () => {
      const loaded = await storage.load();
      expect(loaded.ok && loaded.value.snapshot?.payload.tasks[taskId]?.follow_up_date).toBe(
        "2026-04-11",
      );
    });

    // Tap [+ Note], enter note, submit
    await user.click(screen.getByRole("button", { name: /\+ note/i }));
    const noteInput = screen.getByRole("textbox");
    await user.type(noteInput, "Sent roof photos to estimator");
    await user.click(screen.getByRole("button", { name: /save note|save/i }));

    await waitFor(async () => {
      const loaded = await storage.load();
      const serialized = loaded.ok ? JSON.stringify(loaded.value.snapshot?.payload) : "";
      expect(serialized).toContain("Sent roof photos to estimator");
    });

    // RefinementBar stays mounted across segment switches
    await user.click(screen.getByRole("tab", { name: /waiting/i }));
    expect(screen.getByText("Request Roof Leak Quote")).toBeInTheDocument();

    // Click [Undo Flip] -> restores pre-Hand-Off state (me, no follow_up_date)
    await user.click(screen.getByRole("button", { name: /^undo flip$|^undo hand off$/i }));

    await waitFor(async () => {
      const loaded = await storage.load();
      const restored = loaded.ok ? loaded.value.snapshot?.payload.tasks[taskId] : undefined;
      expect(restored?.ball_in_court).toBe("me");
      expect(restored?.follow_up_date).toBeNull();
    });

    // Back in Do Now
    await user.click(screen.getByRole("tab", { name: /do now/i }));
    expect(await screen.findByText("Request Roof Leak Quote")).toBeInTheDocument();

    storage.close();
  });

  it("Journey 4 (AC-4, AC-7, AC-9): Done -> Recently completed -> Reopen", async () => {
    const user = userEvent.setup();
    const ctx = createMutationCtx("j4");
    let graph = createEmptyGraph();

    const taskRes = unwrap(
      createTask(
        graph,
        { title: "Replace Smoke Detector Battery", priority: "P1", execution_type: "diy" },
        ctx,
      ),
    );
    graph = taskRes.graph;
    const taskId = taskRes.entity.id;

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

    await screen.findByText("Replace Smoke Detector Battery");

    // 1-tap Done
    await user.click(screen.getByRole("button", { name: /^done$/i }));

    // Refinement toast displays completed entity title; dismiss it to simulate Undo expiry
    await screen.findByText(/replace smoke detector battery/i);
    const dismissButton = screen.getByRole("button", { name: /dismiss/i });
    await user.click(dismissButton);

    // Muted "Recently completed (1)" link appears in Do Now
    const recentlyCompletedBtn = await screen.findByRole("button", {
      name: /recently completed \(1\)/i,
    });
    await user.click(recentlyCompletedBtn);

    // Quick Search modal opens with Recently Completed & Canceled and 1-tap Reopen
    const searchDialog = await screen.findByRole("dialog", { name: /quick search/i });
    expect(within(searchDialog).getByText("Replace Smoke Detector Battery")).toBeInTheDocument();

    await user.click(within(searchDialog).getByRole("button", { name: /reopen/i }));

    // Close Quick Search if still open and verify task is back in Do Now
    if (screen.queryByRole("dialog", { name: /quick search/i }) !== null) {
      await user.keyboard("{Escape}");
    }

    expect(await screen.findByText("Replace Smoke Detector Battery")).toBeInTheDocument();
    const loaded = await storage.load();
    expect(loaded.ok && loaded.value.snapshot?.payload.tasks[taskId]?.status).toBe("todo");

    storage.close();
  });

  it("Journey 5 (AC-1, AC-9): EntityInspectionDrawer back-stack (← Back), inline title edit, and Filter Focus to <Space>", async () => {
    const user = userEvent.setup();
    const ctx = createMutationCtx("j5");
    let graph = createEmptyGraph();

    const kitchenSpace = unwrap(createSpace(graph, { title: "Kitchen" }, ctx));
    graph = kitchenSpace.graph;

    const gardenSpace = unwrap(createSpace(graph, { title: "Garden" }, ctx));
    graph = gardenSpace.graph;

    const deliverable = unwrap(
      createDeliverable(graph, { title: "Cabinet Upgrade", priority: "P1" }, ctx),
    );
    graph = deliverable.graph;
    graph = unwrap(addInSpace(graph, deliverable.entity.id, kitchenSpace.entity.id)).graph;

    const kitchenTask = unwrap(
      createTask(
        graph,
        { title: "Mesure Sink Countertop", priority: "P1", execution_type: "diy" },
        ctx,
      ),
    );
    graph = kitchenTask.graph;
    graph = unwrap(addFulfills(graph, kitchenTask.entity.id, deliverable.entity.id)).graph;
    graph = unwrap(addInSpace(graph, kitchenTask.entity.id, kitchenSpace.entity.id)).graph;

    const gardenTask = unwrap(
      createTask(graph, { title: "Trim Hedge Border", priority: "P2", execution_type: "diy" }, ctx),
    );
    graph = gardenTask.graph;
    graph = unwrap(addInSpace(graph, gardenTask.entity.id, gardenSpace.entity.id)).graph;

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
        }}
      />,
    );

    // Open drawer by clicking the task title
    await user.click(await screen.findByText("Mesure Sink Countertop"));

    const drawer = await screen.findByRole("dialog");
    expect(within(drawer).getByText("Mesure Sink Countertop")).toBeInTheDocument();

    // Inline title edit typo fix
    await user.click(within(drawer).getByRole("button", { name: /edit title/i }));
    const titleInput = within(drawer).getByRole("textbox", { name: /title/i });
    await user.clear(titleInput);
    await user.type(titleInput, "Measure Sink Countertop");
    await user.click(within(drawer).getByRole("button", { name: /^save$/i }));

    await waitFor(() => {
      expect(within(drawer).getByText("Measure Sink Countertop")).toBeInTheDocument();
    });

    // Navigate to Kitchen space inside Drawer (pushes onto back-stack)
    await user.click(within(drawer).getByRole("button", { name: /kitchen/i }));
    expect(await within(drawer).findByRole("button", { name: /back/i })).toBeInTheDocument();

    // Pop back to Task via ← Back
    await user.click(within(drawer).getByRole("button", { name: /back/i }));
    await waitFor(() => {
      expect(within(drawer).getByText("Measure Sink Countertop")).toBeInTheDocument();
    });

    // Navigate to Kitchen space again and trigger "Filter Focus to Kitchen"
    await user.click(within(drawer).getByRole("button", { name: /kitchen/i }));
    await user.click(
      await within(drawer).findByRole("button", { name: /filter focus to kitchen/i }),
    );

    // Focus list now filters to Kitchen only
    await waitFor(() => {
      expect(screen.queryByText("Trim Hedge Border")).not.toBeInTheDocument();
    });
    expect(screen.getAllByText("Measure Sink Countertop").length).toBeGreaterThan(0);

    storage.close();
  });

  it("Journey 6 (AC-5, AC-8): QuickContactSheet 'Save to this task' stays open & updates graph", async () => {
    const user = userEvent.setup();
    const ctx = createMutationCtx("j6");
    let graph = createEmptyGraph();

    const bundle = unwrap(
      createBundle(graph, { title: "Electrical Crew", kind: "work_window" }, ctx),
    );
    graph = bundle.graph;

    const contact = unwrap(
      createContact(
        graph,
        {
          name: "Sam Rivera",
          phone: "+1 555-019-2834",
          email: "sam@rivera-example.test",
        },
        ctx,
      ),
    );
    graph = contact.graph;
    graph = unwrap(addHasContact(graph, bundle.entity.id, contact.entity.id)).graph;

    const waitingTask = unwrap(
      createTask(
        graph,
        {
          title: "Confirm Breaker Panel Quote",
          priority: "P1",
          execution_type: "outreach",
          ball_in_court: "external",
          follow_up_date: "2026-04-07",
        },
        ctx,
      ),
    );
    graph = waitingTask.graph;
    graph = unwrap(addInBundle(graph, waitingTask.entity.id, bundle.entity.id)).graph;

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
        }}
      />,
    );

    // Switch to Waiting segment
    await user.click(await screen.findByRole("tab", { name: /waiting/i }));
    const taskTitle = await screen.findByText("Confirm Breaker Panel Quote");
    expect(screen.getByText(/from electrical crew/i)).toBeInTheDocument();

    // Open QuickContactSheet via the row's Contact trigger button
    const taskRow = taskTitle.closest("article") ?? taskTitle.closest("li");
    if (!(taskRow instanceof HTMLElement)) {
      throw new Error("Expected task row container element");
    }
    const contactTrigger = within(taskRow).getByRole("button", {
      name: /contact|vendors/i,
    });
    await user.click(contactTrigger);

    // Verify sanitized WhatsApp/Call/Email links appear
    const whatsappLink = await screen.findByRole("link", { name: /whatsapp/i });
    expect(whatsappLink).toHaveAttribute("href", "https://wa.me/15550192834");
    expect(screen.getByRole("link", { name: /call/i })).toHaveAttribute("href", "tel:+15550192834");
    expect(screen.getByRole("link", { name: /email/i })).toHaveAttribute(
      "href",
      "mailto:sam@rivera-example.test",
    );

    // Click "Save to this task" — sheet stays open and HAS_CONTACT edge is persisted
    const saveToTaskBtn = screen.getByRole("button", { name: /save to this task/i });
    await user.click(saveToTaskBtn);

    await waitFor(async () => {
      const loaded = await storage.load();
      const hasContactEdges = loaded.ok ? loaded.value.snapshot?.payload.edges.has_contact : [];
      expect(
        hasContactEdges?.some(
          (edge) =>
            edge.entity_id === waitingTask.entity.id && edge.contact_id === contact.entity.id,
        ),
      ).toBe(true);
    });

    // Sheet remains open for immediate outreach
    expect(screen.getByRole("link", { name: /whatsapp/i })).toBeInTheDocument();

    storage.close();
  });

  it("Journey 7 (AC-10): 4-step JSON Import -> Restore Previous Data reversible rollback", async () => {
    const user = userEvent.setup();
    const ctx = createMutationCtx("j7");

    let initialGraph = createEmptyGraph();
    initialGraph = unwrap(
      createTask(initialGraph, { title: "Original Household Task", priority: "P1" }, ctx),
    ).graph;

    let incomingGraph = createEmptyGraph();
    incomingGraph = unwrap(
      createTask(incomingGraph, { title: "Imported Backup Task", priority: "P0" }, ctx),
    ).graph;
    const incomingJson = unwrap(
      formatSnapshotForExport(
        createSnapshotEnvelope(incomingGraph, "2026-04-09T11:00:00.000Z"),
        BASE_TODAY,
      ),
    ).json;

    const downloadFile = vi.fn();
    const storage = createCasaOpsMemoryStorage({
      clock: () => BASE_NOW,
      localDateClock: () => BASE_TODAY,
    });
    await seedStorage(storage, initialGraph);

    render(
      <App
        dependencies={{
          storage,
          clock: () => BASE_NOW,
          localDateClock: () => BASE_TODAY,
          downloadFile,
          refinementAutoDismissMs: 60_000,
        }}
      />,
    );

    await screen.findByText("Original Household Task");

    // Open Data & Backup menu -> Import Backup
    await user.click(
      screen.getByRole("button", { name: /temporary browser session|data & backup|offline/i }),
    );
    await user.click(await screen.findByRole("button", { name: /import.*backup/i }));

    const importDialog = await screen.findByRole("dialog", { name: /import.*backup/i });

    // Step 1: paste JSON backup and validate/preview
    const jsonTextarea = within(importDialog).getByRole("textbox");
    fireEvent.change(jsonTextarea, { target: { value: incomingJson } });
    await user.click(within(importDialog).getByRole("button", { name: /validate backup/i }));

    // Step 2-4: side-by-side preview -> confirm replace
    const replaceBtn = await within(importDialog).findByRole("button", {
      name: /^replace local data$/i,
    });
    await user.click(replaceBtn);

    // Imported data is now live
    await screen.findByText("Imported Backup Task");
    expect(screen.queryByText("Original Household Task")).not.toBeInTheDocument();
    expect(downloadFile).toHaveBeenCalledTimes(1);

    // Post-import refinement bar provides direct "Restore Previous Data"
    await user.click(await screen.findByRole("button", { name: /restore previous data/i }));

    // Reversible rollback restores Original Household Task
    await screen.findByText("Original Household Task");
    expect(screen.queryByText("Imported Backup Task")).not.toBeInTheDocument();

    storage.close();
  });

  it("Journey 8 (AC-11): QUOTA_EXCEEDED Unsaved dirty guard (Download Unsaved Backup / Retry Save) & today rollover", async () => {
    const user = userEvent.setup();
    const ctx = createMutationCtx("j8");
    let currentToday: IsoDate = "2026-04-09";

    let graph = createEmptyGraph();
    const taskRes = unwrap(
      createTask(
        graph,
        { title: "Seal Driveway Crack", priority: "P1", execution_type: "diy" },
        ctx,
      ),
    );
    graph = taskRes.graph;

    const futureGate = unwrap(
      createGate(
        graph,
        {
          title: "Permit Window Opens",
          priority: "P1",
          unlock_date: "2026-04-10",
          ball_in_court: "none",
        },
        ctx,
      ),
    );
    graph = futureGate.graph;

    const baseStorage = createCasaOpsMemoryStorage({
      clock: () => BASE_NOW,
      localDateClock: () => currentToday,
    });
    await seedStorage(baseStorage, graph);

    let failQuota = true;
    const originalSave = baseStorage.save.bind(baseStorage);
    const originalSubscribe = baseStorage.subscribe.bind(baseStorage);
    const listeners = new Set<Parameters<typeof baseStorage.subscribe>[0]>();

    vi.spyOn(baseStorage, "save").mockImplementation(async (snapshot, options) => {
      if (failQuota) {
        const quotaError: StorageError = {
          code: "QUOTA_EXCEEDED",
          message: "Quota exceeded",
        };
        return err(quotaError);
      }
      return originalSave(snapshot, options);
    });

    vi.spyOn(baseStorage, "subscribe").mockImplementation((listener) => {
      listeners.add(listener);
      const unsub = originalSubscribe(listener);
      return () => {
        listeners.delete(listener);
        unsub();
      };
    });

    const downloadFile = vi.fn();

    render(
      <App
        dependencies={{
          storage: baseStorage,
          clock: () => BASE_NOW,
          localDateClock: () => currentToday,
          downloadFile,
        }}
      />,
    );

    await screen.findByText("Seal Driveway Crack");

    // Gate with unlock_date 2026-04-10 is not in Do Now on 2026-04-09
    expect(screen.queryByText("Permit Window Opens")).not.toBeInTheDocument();

    // Trigger mutation while quota is exceeded
    await user.click(screen.getByRole("button", { name: /^done$/i }));

    // Unsaved dirty guard banner appears
    expect((await screen.findAllByText(/browser storage is full/i)).length).toBeGreaterThan(0);
    expect(screen.getByRole("button", { name: /retry save/i })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: /download unsaved backup/i })).toBeInTheDocument();

    // External SNAPSHOT_UPDATED must NOT silently overwrite unsaved local state
    act(() => {
      for (const listener of listeners) {
        listener({
          type: "SNAPSHOT_UPDATED",
          source_tab_id: "other-tab",
          revision: 99,
          cause: "save",
        });
      }
    });
    expect((await screen.findAllByText(/another tab saved newer changes/i)).length).toBeGreaterThan(
      0,
    );

    // Download Unsaved Backup exports the dirty unsaved state
    await user.click(screen.getByRole("button", { name: /download unsaved backup/i }));
    expect(downloadFile).toHaveBeenCalledTimes(1);
    const exportedRaw = String(downloadFile.mock.calls[0]?.[1] ?? "");
    expect(exportedRaw).toContain("Seal Driveway Crack");
    expect(exportedRaw).toContain('"status": "done"');

    // Lift quota failure and click Retry Save -> persists and clears Unsaved banner
    failQuota = false;
    await user.click(screen.getByRole("button", { name: /retry save/i }));

    await waitFor(() => {
      expect(screen.queryByText(/browser storage is full/i)).not.toBeInTheDocument();
    });

    // Advance localDateClock to 2026-04-10 and fire focus event -> today rollover recomputes queues
    currentToday = "2026-04-10";
    act(() => {
      window.dispatchEvent(new Event("focus"));
    });

    // Gate unlock_date is now today (2026-04-10), so it surfaces in Ready to Complete / Unlock in Do Now
    expect(await screen.findByText("Permit Window Opens")).toBeInTheDocument();

    baseStorage.close();
  });
});

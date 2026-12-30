import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { StrictMode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { CasaOpsGraph } from "../domain";
import { err, ok } from "../domain";
import {
  type CasaOpsPayloadSummary,
  createCasaOpsMemoryStorage,
  FakeSyncAdapter,
  type StorageAdapter,
  type StorageError,
} from "../storage";

const mockIndexedDbFactory = vi.hoisted(() => vi.fn());
const mockMemoryFactory = vi.hoisted(() => vi.fn());
const mockUsePwaUpdate = vi.hoisted(() => vi.fn());

vi.mock("../storage", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../storage")>();
  mockMemoryFactory.mockImplementation(
    (options?: Parameters<typeof actual.createCasaOpsMemoryStorage>[0]) =>
      actual.createCasaOpsMemoryStorage(options),
  );
  return {
    ...actual,
    createCasaOpsIndexedDbStorage: mockIndexedDbFactory,
    createCasaOpsMemoryStorage: mockMemoryFactory,
  };
});

vi.mock("./pwa/usePwaUpdate", () => ({
  usePwaUpdate: mockUsePwaUpdate,
}));

import { App } from "./App";

function createFailingLoadAdapter(
  error: StorageError,
): StorageAdapter<CasaOpsGraph, CasaOpsPayloadSummary> {
  const base = createCasaOpsMemoryStorage();
  vi.spyOn(base, "load").mockResolvedValue(err(error));
  vi.spyOn(base, "close");
  return base;
}

describe("App root assembly", () => {
  beforeEach(() => {
    window.sessionStorage.clear();
    window.localStorage.clear();
    window.history.replaceState(null, "", "#/focus/do-now");

    mockIndexedDbFactory.mockReset();
    mockMemoryFactory.mockClear();
    mockUsePwaUpdate.mockReset();
    mockUsePwaUpdate.mockReturnValue({
      needRefresh: false,
      offlineReady: false,
      applyUpdate: vi.fn(),
      dismiss: vi.fn(),
    });
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("initializes default IndexedDB storage once when omitted and closes it cleanly on unmount", async () => {
    const adapter = createCasaOpsMemoryStorage();
    const closeSpy = vi.spyOn(adapter, "close");
    mockIndexedDbFactory.mockReturnValue(adapter);

    const { unmount } = render(<App />);

    await waitFor(() => {
      expect(screen.getByRole("button", { name: /load sample household/i })).toBeInTheDocument();
    });

    expect(mockIndexedDbFactory).toHaveBeenCalledTimes(1);
    expect(closeSpy).not.toHaveBeenCalled();

    unmount();

    expect(closeSpy).toHaveBeenCalledTimes(1);
  });

  it("does not instantiate default storage or close a caller-supplied storage adapter on unmount", async () => {
    const callerStorage = createCasaOpsMemoryStorage();
    const closeSpy = vi.spyOn(callerStorage, "close");

    const { unmount } = render(
      <App
        dependencies={{
          storage: callerStorage,
          clock: () => "2026-04-09T10:00:00.000Z",
          localDateClock: () => "2026-04-09",
        }}
      />,
    );

    await waitFor(() => {
      expect(screen.getByRole("button", { name: /load sample household/i })).toBeInTheDocument();
    });

    expect(mockIndexedDbFactory).not.toHaveBeenCalled();

    unmount();

    expect(closeSpy).not.toHaveBeenCalled();
    callerStorage.close();
  });

  it("falls back to default volatile memory storage on STORAGE_UNAVAILABLE and closes owned adapters on unmount", async () => {
    const unavailableAdapter = createFailingLoadAdapter({
      code: "STORAGE_UNAVAILABLE",
      message: "IndexedDB unavailable in private browsing",
    });
    const fallbackAdapter = createCasaOpsMemoryStorage();
    const fallbackCloseSpy = vi.spyOn(fallbackAdapter, "close");

    mockIndexedDbFactory.mockReturnValue(unavailableAdapter);
    mockMemoryFactory.mockReturnValueOnce(fallbackAdapter);

    const clock = () => "2026-04-09T10:00:00.000Z";
    const localDateClock = () => "2026-04-09" as const;

    const { unmount } = render(<App dependencies={{ clock, localDateClock }} />);

    await waitFor(() => {
      expect(screen.getByText(/temporary browser session/i)).toBeInTheDocument();
    });

    expect(mockIndexedDbFactory).toHaveBeenCalledWith({ clock, localDateClock });
    expect(mockMemoryFactory).toHaveBeenCalledWith({ clock, localDateClock });

    unmount();

    expect(unavailableAdapter.close).toHaveBeenCalledTimes(1);
    expect(fallbackCloseSpy).toHaveBeenCalledTimes(1);
  });

  it("renders custom exploreSlot, graphSlot, and captureSlot extensions", async () => {
    const user = userEvent.setup();
    const storage = createCasaOpsMemoryStorage();

    render(
      <App
        dependencies={{
          storage,
          clock: () => "2026-04-09T10:00:00.000Z",
          localDateClock: () => "2026-04-09",
        }}
        exploreSlot={<div data-testid="custom-explore">Custom Explore Slot</div>}
        graphSlot={<div data-testid="custom-graph">Custom Graph Slot</div>}
        captureSlot={<div data-testid="custom-capture">Custom Capture Slot</div>}
      />,
    );

    await waitFor(() => {
      expect(screen.getByTestId("custom-capture")).toBeInTheDocument();
    });

    await user.click(screen.getByRole("button", { name: "Explore" }));
    expect(screen.getByTestId("custom-explore")).toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: "Graph" }));
    expect(screen.getByTestId("custom-graph")).toBeInTheDocument();

    storage.close();
  });

  it.each<{
    readonly code: StorageError["code"];
    readonly canImport: boolean;
  }>([
    { code: "CORRUPT_STORED_DATA", canImport: true },
    { code: "UNSUPPORTED_SCHEMA_VERSION", canImport: false },
    { code: "MIGRATION_FAILED", canImport: true },
    { code: "UPGRADE_BLOCKED", canImport: false },
    { code: "STORAGE_TIMEOUT", canImport: false },
  ])(
    "renders StorageRecoveryView with ImportBackupModal and PwaUpdateBanner during $code recovery",
    async ({ code, canImport }) => {
      const user = userEvent.setup();
      const applyUpdate = vi.fn();
      mockUsePwaUpdate.mockReturnValue({
        needRefresh: true,
        offlineReady: false,
        applyUpdate,
        dismiss: vi.fn(),
      });

      const brokenStorage = createFailingLoadAdapter({
        code,
        message: `Simulated ${code}`,
      });
      vi.spyOn(brokenStorage, "exportRawStoredJson").mockResolvedValue(
        ok({ filename: "recovery.json", json: "{}", byte_size: 2 }),
      );

      render(
        <App
          dependencies={{
            storage: brokenStorage,
            clock: () => "2026-04-09T10:00:00.000Z",
            localDateClock: () => "2026-04-09",
          }}
        />,
      );

      const recoveryMain = await screen.findByRole("main", { name: /storage recovery/i });
      expect(recoveryMain.querySelector("h1")?.textContent?.trim().length).toBeGreaterThan(0);

      // AppShell primary nav must not replace the recovery screen
      expect(
        screen.queryByRole("navigation", { name: /primary navigation/i }),
      ).not.toBeInTheDocument();

      // PwaUpdateBanner stays mounted during recovery
      expect(screen.getByText(/a new version of casaops is available/i)).toBeInTheDocument();

      if (canImport) {
        const importButton = screen.getByRole("button", { name: /import valid json backup/i });
        await user.click(importButton);
        expect(screen.getByRole("dialog", { name: /import.*backup/i })).toBeInTheDocument();
      }
    },
  );

  it("renders PwaUpdateBanner in normal operational mode and wires update/dismiss actions", async () => {
    const user = userEvent.setup();
    const applyUpdate = vi.fn();
    const dismiss = vi.fn();
    mockUsePwaUpdate.mockReturnValue({
      needRefresh: true,
      offlineReady: false,
      applyUpdate,
      dismiss,
    });

    const storage = createCasaOpsMemoryStorage();
    render(
      <App
        dependencies={{
          storage,
          clock: () => "2026-04-09T10:00:00.000Z",
          localDateClock: () => "2026-04-09",
        }}
      />,
    );

    await waitFor(() => {
      expect(screen.getByRole("button", { name: /load sample household/i })).toBeInTheDocument();
    });

    await user.click(screen.getByRole("button", { name: /reload now|reload/i }));
    expect(applyUpdate).toHaveBeenCalledTimes(1);

    await user.click(screen.getByRole("button", { name: /later|dismiss/i }));
    expect(dismiss).toHaveBeenCalledTimes(1);

    storage.close();
  });

  it("survives React.StrictMode double-mount with an open persistent default storage adapter", async () => {
    const createdAdapters: {
      readonly adapter: StorageAdapter<CasaOpsGraph, CasaOpsPayloadSummary>;
      isClosed: () => boolean;
    }[] = [];

    mockIndexedDbFactory.mockImplementation(() => {
      const base = createCasaOpsMemoryStorage();
      let closed = false;
      const originalLoad = base.load.bind(base);
      const originalClose = base.close.bind(base);

      Object.defineProperty(base, "persistence_mode", {
        value: "persistent",
        configurable: true,
      });

      vi.spyOn(base, "load").mockImplementation(async () => {
        if (closed) {
          return err({
            code: "STORAGE_UNAVAILABLE",
            message: "Storage adapter has been closed.",
          });
        }
        return originalLoad();
      });

      vi.spyOn(base, "close").mockImplementation(() => {
        closed = true;
        originalClose();
      });

      createdAdapters.push({ adapter: base, isClosed: () => closed });
      return base;
    });

    const { unmount } = render(
      <StrictMode>
        <App />
      </StrictMode>,
    );

    await waitFor(() => {
      expect(screen.getByRole("button", { name: /load sample household/i })).toBeInTheDocument();
    });

    // Must remain on the open persistent adapter — NOT fall back to volatile session
    expect(screen.queryByText(/temporary browser session/i)).not.toBeInTheDocument();
    expect(createdAdapters.length).toBeGreaterThanOrEqual(2);

    const activeEntry = createdAdapters[createdAdapters.length - 1];
    expect(activeEntry?.isClosed()).toBe(false);

    for (const previous of createdAdapters.slice(0, -1)) {
      expect(previous.isClosed()).toBe(true);
    }

    unmount();

    expect(activeEntry?.isClosed()).toBe(true);
  });

  it("displays and dismisses errorNotice alert banner during recovery mode", async () => {
    const user = userEvent.setup();
    const brokenStorage = createFailingLoadAdapter({
      code: "CORRUPT_STORED_DATA",
      message: "Corrupt snapshot record",
    });
    vi.spyOn(brokenStorage, "exportRawStoredJson").mockResolvedValue(
      err({
        code: "STORAGE_UNAVAILABLE",
        message: "Raw recovery export failed.",
      }),
    );

    render(
      <App
        dependencies={{
          storage: brokenStorage,
          clock: () => "2026-04-09T10:00:00.000Z",
          localDateClock: () => "2026-04-09",
        }}
      />,
    );

    await screen.findByRole("main", { name: /storage recovery/i });

    await user.click(screen.getByRole("button", { name: /download raw recovery file/i }));

    const alert = await screen.findByRole("alert");
    expect(alert).toHaveTextContent("Raw recovery export failed.");

    await user.click(screen.getByRole("button", { name: /dismiss error/i }));
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
  });

  it("supports Explore perspective switching, Space specs CRUD, Link Gate to Bundle, and safe delete with Undo reopen end-to-end", async () => {
    const user = userEvent.setup();
    const storage = createCasaOpsMemoryStorage();

    render(
      <App
        dependencies={{
          storage,
          clock: () => "2026-04-09T10:00:00.000Z",
          localDateClock: () => "2026-04-09",
        }}
      />,
    );

    // Load sample household so Explore has rich synthetic spaces, gates, deliverables, tasks, bundles, contacts
    const loadSampleBtn = await screen.findByRole("button", { name: /load sample household/i });
    await user.click(loadSampleBtn);

    // Navigate to Explore -> defaults to #/explore/spaces
    await user.click(screen.getByRole("button", { name: /^Explore$/i }));
    await waitFor(() => {
      expect(window.location.hash).toBe("#/explore/spaces");
    });

    // Switch to Bundles perspective via mobile/desktop nav and open Link Gate to Bundle modal
    const bundlesTabOrLink =
      screen.queryByRole("tab", { name: /Bundles/i }) ??
      screen.getByRole("link", { name: /Bundles/i });
    await user.click(bundlesTabOrLink);
    await waitFor(() => {
      expect(window.location.hash).toBe("#/explore/bundles");
    });

    // Trigger Link Gate modal from a Bundle card
    const [firstLinkGateButton] = await screen.findAllByRole("button", { name: /Link Gate/i });
    if (firstLinkGateButton === undefined) {
      throw new Error("Expected Link Gate button");
    }
    await user.click(firstLinkGateButton);
    const bulkWireDialog = await screen.findByRole("dialog", { name: /Link Gate to Bundle/i });
    expect(bulkWireDialog).toBeInTheDocument();

    // Close BulkWireGateModal via close button
    await user.click(screen.getByRole("button", { name: /Close/i }));
    await waitFor(() => {
      expect(
        screen.queryByRole("dialog", { name: /Link Gate to Bundle/i }),
      ).not.toBeInTheDocument();
    });

    // Switch back to Spaces, create a new Space via CreateSpaceModal, add a pinned spec, then delete + Undo reopen
    const spacesTabOrLink =
      screen.queryByRole("tab", { name: /Spaces/i }) ??
      screen.getByRole("link", { name: /Spaces/i });
    await user.click(spacesTabOrLink);
    await waitFor(() => {
      expect(window.location.hash).toBe("#/explore/spaces");
    });

    await user.click(screen.getByRole("button", { name: /\+ New Space/i }));
    const createDialog = await screen.findByRole("dialog", { name: /New Space/i });
    expect(createDialog).toBeInTheDocument();

    await user.type(screen.getByLabelText(/^Title$/i), "Sunroom Alcove");
    await user.click(screen.getByRole("button", { name: /Create Space/i }));

    // New Space opens in EntityInspectionDrawer
    await waitFor(() => {
      expect(screen.queryByRole("dialog", { name: /New Space/i })).not.toBeInTheDocument();
    });
    expect(await screen.findByRole("heading", { name: /Sunroom Alcove/i })).toBeInTheDocument();

    // Add a pinned reference spec on Sunroom Alcove
    const [firstAddSpecButton] = screen.getAllByRole("button", { name: /\+ Add Spec/i });
    if (firstAddSpecButton === undefined) {
      throw new Error("Expected + Add Spec button");
    }
    await user.click(firstAddSpecButton);
    await user.type(screen.getByLabelText(/Label/i), "Window width");
    await user.type(screen.getByLabelText(/Value/i), "180 cm");
    await user.click(screen.getByRole("button", { name: /^Save$/i }));
    expect(await screen.findByText("180 cm", undefined, { timeout: 5_000 })).toBeInTheDocument();

    // Safe delete from drawer overflow menu -> confirm in DeleteEntityDialog
    await user.click(screen.getByRole("button", { name: /^More actions$/i }));
    await user.click(screen.getByRole("menuitem", { name: /Delete Space/i }));

    const deleteDialog = await screen.findByRole("dialog", { name: /Delete "Sunroom Alcove"\?/i });
    expect(deleteDialog).toBeInTheDocument();
    expect(deleteDialog).toHaveTextContent(/1 pinned spec/i);

    await user.click(screen.getByRole("button", { name: /^Delete Space$/i }));

    await waitFor(
      () => {
        expect(
          screen.queryByRole("dialog", { name: /Delete "Sunroom Alcove"\?/i }),
        ).not.toBeInTheDocument();
      },
      { timeout: 5_000 },
    );

    // Refinement bar shows Undo; clicking Undo restores Sunroom Alcove and reopens it in the drawer
    const undoBtn = await screen.findByRole("button", { name: /^Undo/i }, { timeout: 5_000 });
    await user.click(undoBtn);

    expect(
      await screen.findByRole("heading", { name: /Sunroom Alcove/i }, { timeout: 5_000 }),
    ).toBeInTheDocument();

    storage.close();
  }, 15_000);

  it("mounts QuickCaptureDrawer by default with 4-entity tab switcher and DiscoveryExpansionDrawer when expanding a discovery task", async () => {
    const user = userEvent.setup();
    const storage = createCasaOpsMemoryStorage();

    render(
      <App
        dependencies={{
          storage,
          clock: () => "2026-04-09T10:00:00.000Z",
          localDateClock: () => "2026-04-09",
        }}
      />,
    );

    const captureFirstBtn = await screen.findByRole("button", { name: /capture first item/i });
    await user.click(captureFirstBtn);

    const captureDialog = await screen.findByRole("dialog", { name: /quick capture/i });
    expect(captureDialog).toBeInTheDocument();
    expect(screen.getByRole("tab", { name: /^Task$/i })).toBeInTheDocument();
    expect(screen.getByRole("tab", { name: /^Deliverable$/i })).toBeInTheDocument();
    expect(screen.getByRole("tab", { name: /^Gate$/i })).toBeInTheDocument();
    expect(screen.getByRole("tab", { name: /^Contact$/i })).toBeInTheDocument();

    // Capture a synthetic discovery task via QuickCaptureDrawer
    await user.type(within(captureDialog).getByLabelText(/^Title/i), "Research solar attic fans");
    await user.click(within(captureDialog).getByRole("button", { name: /^Type:/i }));
    await user.click(within(captureDialog).getByRole("button", { name: /Discovery/i }));
    await user.click(within(captureDialog).getByRole("button", { name: /^Save$/i }));

    await waitFor(() => {
      expect(screen.queryByRole("dialog", { name: /quick capture/i })).not.toBeInTheDocument();
    });

    // Click Expand quick action on the discovery task row in Focus -> Do Now
    const expandBtn = await screen.findByRole("button", { name: /^Expand$/i });
    await user.click(expandBtn);

    expect(
      await screen.findByRole("dialog", { name: /expand into follow-up work/i }),
    ).toBeInTheDocument();

    storage.close();
  });

  it("preserves Phase 1 zero-config parity with zero cloud sync CTA when VITE_FIREBASE_* is unset", async () => {
    const storage = createCasaOpsMemoryStorage();
    render(
      <App
        dependencies={{
          storage,
          clock: () => "2026-04-09T10:00:00.000Z",
          localDateClock: () => "2026-04-09",
        }}
      />,
    );

    await screen.findByRole("button", { name: /load sample household/i });
    expect(
      screen.queryByRole("button", { name: /sign in with google to load your household/i }),
    ).not.toBeInTheDocument();
    storage.close();
  });

  it("wires CasaOpsSyncProvider, SyncModal, SyncToast, and AppShell shortcut suppression when syncAdapter is configured", async () => {
    const user = userEvent.setup();
    const storage = createCasaOpsMemoryStorage({
      clock: () => "2026-04-09T10:00:00.000Z",
      localDateClock: () => "2026-04-09",
    });
    Object.defineProperty(storage, "persistence_mode", { value: "persistent", configurable: true });

    const syncAdapter = new FakeSyncAdapter({
      configured: true,
      initialUser: null,
      households: [],
      clock: () => "2026-04-09T10:00:00.000Z",
    });
    syncAdapter.setNextSignInOutcome(
      ok({
        uid: "uid_app_1",
        display_name: "Alex",
        email: "alex@example.test",
      }),
    );

    render(
      <App
        dependencies={{
          storage,
          syncAdapter,
          syncCoordinatorOptions: { debounceMs: 10 },
          clock: () => "2026-04-09T10:00:00.000Z",
          localDateClock: () => "2026-04-09",
        }}
      />,
    );

    // Empty state displays secondary Sign in with Google CTA
    const signInCta = await screen.findByRole("button", {
      name: /sign in with google to load your household/i,
    });
    await user.click(signInCta);

    // 0 households -> SyncModal auto-opens Access Pending
    const accessDialog = await screen.findByRole("dialog", {
      name: /connect your account to a household/i,
    });
    expect(accessDialog).toBeInTheDocument();

    // AppShell global shortcut "c" must NOT open QuickCaptureDrawer while SyncModal is open
    await user.keyboard("c");
    expect(screen.queryByRole("dialog", { name: /quick capture/i })).not.toBeInTheDocument();

    storage.close();
  });
});

import { act, fireEvent, renderHook, screen, waitFor } from "@testing-library/react";
import type React from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  addDependency,
  addFulfills,
  addHasContact,
  addInBundle,
  addInSpace,
  type BackupMetadata,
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
  type IsoDate,
  type IsoTimestamp,
  ok,
  transitionStatus,
} from "../../domain";
import {
  type CasaOpsPayloadSummary,
  createCasaOpsMemoryStorage,
  type StorageAdapter,
  type StorageChangeEvent,
  type StorageChangeListener,
  type StorageError,
} from "../../storage";
import { EXPLORE_SESSION_STORAGE_KEY } from "../explore/sessionState";
import { FOCUS_SESSION_STORAGE_KEY } from "../focus/filters";
import { CasaOpsAppProvider } from "./CasaOpsAppProvider";
import { type CasaOpsRuntimeDependencies, useCasaOpsApp } from "./context";
import { DEMO_FLAG_STORAGE_KEY } from "./sampleHousehold";

const FIXED_NOW: IsoTimestamp = "2026-10-15T12:00:00.000Z";
const FIXED_TODAY: IsoDate = "2026-10-15";

function unwrap<T>(res: { readonly ok: true; readonly value: T } | { readonly ok: false }): T {
  if (!res.ok) {
    throw new Error("Expected ok result in test fixture setup");
  }
  return res.value;
}

function setViewportMatchMedia(isDesktop: boolean): void {
  Object.defineProperty(window, "matchMedia", {
    configurable: true,
    writable: true,
    value: vi.fn((query: string) => ({
      matches: query === "(min-width: 768px)" ? isDesktop : false,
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

function createWrapper(dependencies: CasaOpsRuntimeDependencies) {
  return function Wrapper({ children }: { readonly children: React.ReactNode }) {
    return <CasaOpsAppProvider dependencies={dependencies}>{children}</CasaOpsAppProvider>;
  };
}

async function seedStorage(
  storage: StorageAdapter<CasaOpsGraph, CasaOpsPayloadSummary>,
  graph: CasaOpsGraph,
  now: IsoTimestamp = FIXED_NOW,
): Promise<number> {
  const saved = await storage.save(createSnapshotEnvelope(graph, now), { now });
  if (!saved.ok) {
    throw new Error(`Failed to seed storage: ${saved.error.message}`);
  }
  return saved.value.revision;
}

function createSubscribableAdapterWrapper(
  inner: StorageAdapter<CasaOpsGraph, CasaOpsPayloadSummary>,
  overrides?: Partial<StorageAdapter<CasaOpsGraph, CasaOpsPayloadSummary>>,
): {
  readonly adapter: StorageAdapter<CasaOpsGraph, CasaOpsPayloadSummary>;
  readonly emit: (event: StorageChangeEvent) => void;
} {
  const listeners = new Set<StorageChangeListener>();
  const adapter: StorageAdapter<CasaOpsGraph, CasaOpsPayloadSummary> = {
    get persistence_mode() {
      return overrides?.persistence_mode ?? inner.persistence_mode;
    },
    load: (...args) => (overrides?.load ? overrides.load(...args) : inner.load(...args)),
    save: (...args) => (overrides?.save ? overrides.save(...args) : inner.save(...args)),
    clear: (...args) => (overrides?.clear ? overrides.clear(...args) : inner.clear(...args)),
    getMetadata: (...args) =>
      overrides?.getMetadata ? overrides.getMetadata(...args) : inner.getMetadata(...args),
    dismissBackupNudge: (...args) =>
      overrides?.dismissBackupNudge
        ? overrides.dismissBackupNudge(...args)
        : inner.dismissBackupNudge(...args),
    exportJson: (...args) =>
      overrides?.exportJson ? overrides.exportJson(...args) : inner.exportJson(...args),
    markExported: (...args) =>
      overrides?.markExported ? overrides.markExported(...args) : inner.markExported(...args),
    exportRawStoredJson: (...args) =>
      overrides?.exportRawStoredJson
        ? overrides.exportRawStoredJson(...args)
        : inner.exportRawStoredJson(...args),
    previewImport: (...args) =>
      overrides?.previewImport ? overrides.previewImport(...args) : inner.previewImport(...args),
    commitImport: (...args) =>
      overrides?.commitImport ? overrides.commitImport(...args) : inner.commitImport(...args),
    importJson: (...args) =>
      overrides?.importJson ? overrides.importJson(...args) : inner.importJson(...args),
    getPreImportBackupSummary: (...args) =>
      overrides?.getPreImportBackupSummary
        ? overrides.getPreImportBackupSummary(...args)
        : inner.getPreImportBackupSummary(...args),
    restorePreImportBackup: (...args) =>
      overrides?.restorePreImportBackup
        ? overrides.restorePreImportBackup(...args)
        : inner.restorePreImportBackup(...args),
    clearPreImportBackup: (...args) =>
      overrides?.clearPreImportBackup
        ? overrides.clearPreImportBackup(...args)
        : inner.clearPreImportBackup(...args),
    getSyncWatermark: (...args) =>
      overrides?.getSyncWatermark
        ? overrides.getSyncWatermark(...args)
        : inner.getSyncWatermark(...args),
    applyRemoteSnapshot: (...args) =>
      overrides?.applyRemoteSnapshot
        ? overrides.applyRemoteSnapshot(...args)
        : inner.applyRemoteSnapshot(...args),
    updateSyncWatermark: (...args) =>
      overrides?.updateSyncWatermark
        ? overrides.updateSyncWatermark(...args)
        : inner.updateSyncWatermark(...args),
    savePreImportBackup: (...args) =>
      overrides?.savePreImportBackup
        ? overrides.savePreImportBackup(...args)
        : inner.savePreImportBackup(...args),
    subscribe(listener) {
      listeners.add(listener);
      const unsubInner = inner.subscribe(listener);
      return () => {
        listeners.delete(listener);
        unsubInner();
      };
    },
    close: () => inner.close(),
  };

  return {
    adapter,
    emit(event) {
      for (const listener of listeners) {
        listener(event);
      }
    },
  };
}

describe("CasaOpsAppProvider", () => {
  beforeEach(() => {
    window.localStorage.clear();
    window.sessionStorage.clear();
    window.history.replaceState(null, "", "#/focus/do-now");
    setViewportMatchMedia(false);
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  describe("Boot lifecycle, recovery states, volatile fallback & today rollover (AC-11)", () => {
    it("boots into volatile_empty for an empty volatile storage and volatile_ready when data exists", async () => {
      const storage = createCasaOpsMemoryStorage({
        clock: () => FIXED_NOW,
        localDateClock: () => FIXED_TODAY,
      });

      const { result, unmount } = renderHook(() => useCasaOpsApp(), {
        wrapper: createWrapper({
          storage,
          clock: () => FIXED_NOW,
          localDateClock: () => FIXED_TODAY,
        }),
      });

      await waitFor(() => expect(result.current.bootStatus).toBe("volatile_empty"));
      expect(result.current.isEmpty).toBe(true);
      expect(result.current.persistenceMode).toBe("volatile");
      unmount();

      // Seed a task and boot again
      const g = unwrap(
        createTask(createEmptyGraph(), { id: "task_boot", title: "Boot Task" }, { now: FIXED_NOW }),
      ).graph;
      await seedStorage(storage, g);

      const { result: result2 } = renderHook(() => useCasaOpsApp(), {
        wrapper: createWrapper({
          storage,
          clock: () => FIXED_NOW,
          localDateClock: () => FIXED_TODAY,
        }),
      });

      await waitFor(() => expect(result2.current.bootStatus).toBe("volatile_ready"));
      expect(result2.current.isEmpty).toBe(false);
      expect(result2.current.graph.tasks.task_boot?.title).toBe("Boot Task");
    });

    it("falls back to volatile storage when initial load returns STORAGE_UNAVAILABLE", async () => {
      const primary = createCasaOpsMemoryStorage();
      const unavailableError: StorageError = {
        code: "STORAGE_UNAVAILABLE",
        message: "IndexedDB disabled in private mode",
      };
      const { adapter } = createSubscribableAdapterWrapper(primary, {
        persistence_mode: "persistent",
        load: async () => err(unavailableError),
      });

      const fallbackStorage = createCasaOpsMemoryStorage({
        clock: () => FIXED_NOW,
        localDateClock: () => FIXED_TODAY,
      });
      const fallbackFactory = vi.fn(() => fallbackStorage);

      const { result } = renderHook(() => useCasaOpsApp(), {
        wrapper: createWrapper({
          storage: adapter,
          fallbackStorageFactory: fallbackFactory,
          clock: () => FIXED_NOW,
          localDateClock: () => FIXED_TODAY,
        }),
      });

      await waitFor(() => expect(result.current.bootStatus).toBe("volatile_empty"));
      expect(fallbackFactory).toHaveBeenCalledTimes(1);
      expect(result.current.persistenceMode).toBe("volatile");
    });

    it.each<[StorageError["code"], string]>([
      ["CORRUPT_STORED_DATA", "recovery_corrupt"],
      ["UNSUPPORTED_SCHEMA_VERSION", "recovery_unsupported"],
      ["MIGRATION_FAILED", "recovery_migration_failed"],
      ["UPGRADE_BLOCKED", "recovery_upgrade_blocked"],
      ["DATABASE_VERSION_MISMATCH", "recovery_upgrade_blocked"],
      ["STORAGE_TIMEOUT", "recovery_timeout"],
    ])("maps boot load error %s to bootStatus %s", async (errorCode, expectedStatus) => {
      const inner = createCasaOpsMemoryStorage();
      const fallbackFactory = vi.fn(() => createCasaOpsMemoryStorage());
      const { adapter } = createSubscribableAdapterWrapper(inner, {
        persistence_mode: "persistent",
        load: async () => err({ code: errorCode, message: `Error ${errorCode}` }),
      });

      const { result } = renderHook(() => useCasaOpsApp(), {
        wrapper: createWrapper({
          storage: adapter,
          fallbackStorageFactory: fallbackFactory,
          clock: () => FIXED_NOW,
          localDateClock: () => FIXED_TODAY,
        }),
      });

      await waitFor(() => expect(result.current.bootStatus).toBe(expectedStatus));
      expect(result.current.bootError?.code).toBe(errorCode);
      expect(fallbackFactory).not.toHaveBeenCalled();
    });

    it("preserves edits in unsavedState when save() fails with STORAGE_TIMEOUT", async () => {
      const inner = createCasaOpsMemoryStorage();
      const g = unwrap(
        createTask(
          createEmptyGraph(),
          { id: "task_1", title: "Existing Task" },
          { now: FIXED_NOW },
        ),
      ).graph;
      await seedStorage(inner, g);
      const { adapter } = createSubscribableAdapterWrapper(inner, {
        persistence_mode: "persistent",
        save: async () =>
          err({
            code: "STORAGE_TIMEOUT",
            message: "IndexedDB transaction timed out after 10000ms.",
          }),
      });

      const { result } = renderHook(() => useCasaOpsApp(), {
        wrapper: createWrapper({
          storage: adapter,
          clock: () => FIXED_NOW,
          localDateClock: () => FIXED_TODAY,
        }),
      });

      await waitFor(() => expect(result.current.bootStatus).toBe("ready"));

      const completed = await act(async () => result.current.completeOrUnlock("task_1"));

      expect(completed).toBe(false);
      expect(result.current.unsavedState).not.toBeNull();
      expect(result.current.errorNotice).toMatch(/stopped responding/i);
    });

    it("flags databaseVersionChanged and blocks writes on DATABASE_VERSION_CHANGE", async () => {
      const inner = createCasaOpsMemoryStorage();
      const g = unwrap(
        createTask(createEmptyGraph(), { id: "task_1", title: "Task 1" }, { now: FIXED_NOW }),
      ).graph;
      await seedStorage(inner, g);
      const { adapter, emit } = createSubscribableAdapterWrapper(inner);

      const { result } = renderHook(() => useCasaOpsApp(), {
        wrapper: createWrapper({
          storage: adapter,
          clock: () => FIXED_NOW,
          localDateClock: () => FIXED_TODAY,
        }),
      });

      await waitFor(() => expect(result.current.bootStatus).toBe("volatile_ready"));

      act(() => {
        emit({ type: "DATABASE_VERSION_CHANGE", old_version: 1, new_version: 2 });
      });

      expect(result.current.databaseVersionChanged).toBe(true);
      const completed = await act(async () => result.current.completeOrUnlock("task_1"));
      expect(completed).toBe(false);
      expect(result.current.errorNotice).toContain("Reload");
    });

    it("recomputes derived queues automatically when today advances on focus", async () => {
      let currentDay: IsoDate = "2026-10-15";
      const storage = createCasaOpsMemoryStorage();
      const g = unwrap(
        createGate(
          createEmptyGraph(),
          {
            id: "gate_tomorrow",
            title: "Inspection Window",
            unlock_date: "2026-10-16",
            ball_in_court: "none",
          },
          { now: FIXED_NOW },
        ),
      ).graph;
      await seedStorage(storage, g);

      const { result } = renderHook(() => useCasaOpsApp(), {
        wrapper: createWrapper({
          storage,
          clock: () => FIXED_NOW,
          localDateClock: () => currentDay,
        }),
      });

      await waitFor(() => expect(result.current.bootStatus).toBe("volatile_ready"));
      expect(result.current.derived.queues.ready_to_complete_or_unlock).not.toContain(
        "gate_tomorrow",
      );

      currentDay = "2026-10-16";
      act(() => {
        window.dispatchEvent(new Event("focus"));
      });

      await waitFor(() => expect(result.current.today).toBe("2026-10-16"));
      expect(result.current.derived.queues.ready_to_complete_or_unlock).toContain("gate_tomorrow");
    });
  });

  describe("AC-3: Atomic resumeDeferredTargets & cancellation review dismissals", () => {
    it("atomically resumes deferred task and deliverable in one save and reverts both on undo", async () => {
      const storage = createCasaOpsMemoryStorage();
      let g = createEmptyGraph();
      g = unwrap(
        createTask(
          g,
          { id: "task_def", title: "Deferred Task", status: "deferred" },
          { now: FIXED_NOW },
        ),
      ).graph;
      g = unwrap(
        createDeliverable(
          g,
          { id: "deliv_def", title: "Deferred Deliverable", status: "deferred" },
          { now: FIXED_NOW },
        ),
      ).graph;
      await seedStorage(storage, g);

      const saveSpy = vi.spyOn(storage, "save");

      const { result } = renderHook(() => useCasaOpsApp(), {
        wrapper: createWrapper({
          storage,
          clock: () => FIXED_NOW,
          localDateClock: () => FIXED_TODAY,
        }),
      });

      await waitFor(() => expect(result.current.bootStatus).toBe("volatile_ready"));
      saveSpy.mockClear();

      const resumed = await act(async () =>
        result.current.resumeDeferredTargets(["task_def", "deliv_def"]),
      );
      expect(resumed).toBe(true);
      expect(saveSpy).toHaveBeenCalledTimes(1);
      expect(result.current.graph.tasks.task_def?.status).toBe("todo");
      expect(result.current.graph.deliverables.deliv_def?.status).toBe("planned");
      expect(result.current.refinement?.canUndo).toBe(true);

      const undone = await act(async () => result.current.undoLastAction());
      expect(undone).toBe(true);
      expect(result.current.graph.tasks.task_def?.status).toBe("deferred");
      expect(result.current.graph.deliverables.deliv_def?.status).toBe("deferred");
    });

    it("dismisses a single cancellation review or all reviews atomically", async () => {
      const storage = createCasaOpsMemoryStorage();
      let g = createEmptyGraph();
      g = unwrap(createTask(g, { id: "prereq_1", title: "Prereq 1" }, { now: FIXED_NOW })).graph;
      g = unwrap(createTask(g, { id: "prereq_2", title: "Prereq 2" }, { now: FIXED_NOW })).graph;
      g = unwrap(createTask(g, { id: "dep_task", title: "Dependent" }, { now: FIXED_NOW })).graph;
      g = unwrap(addDependency(g, "dep_task", "prereq_1")).graph;
      g = unwrap(addDependency(g, "dep_task", "prereq_2")).graph;
      let seq = 0;
      const ctx = { now: FIXED_NOW, nextId: () => `rev_${++seq}` };
      g = unwrap(transitionStatus(g, "prereq_1", "canceled", ctx, FIXED_TODAY)).graph;
      g = unwrap(transitionStatus(g, "prereq_2", "canceled", ctx, FIXED_TODAY)).graph;
      await seedStorage(storage, g);

      const saveSpy = vi.spyOn(storage, "save");

      const { result } = renderHook(() => useCasaOpsApp(), {
        wrapper: createWrapper({
          storage,
          clock: () => FIXED_NOW,
          localDateClock: () => FIXED_TODAY,
        }),
      });

      await waitFor(() => expect(result.current.bootStatus).toBe("volatile_ready"));
      expect(
        result.current.derived.queues.prerequisite_canceled_review[0]?.review_ids,
      ).toHaveLength(2);

      saveSpy.mockClear();
      const singleOk = await act(async () =>
        result.current.dismissCancellationReviewItem("dep_task", "prereq_1"),
      );
      expect(singleOk).toBe(true);
      expect(saveSpy).toHaveBeenCalledTimes(1);
      expect(
        result.current.derived.queues.prerequisite_canceled_review[0]?.review_ids,
      ).toHaveLength(1);

      // Undo and test dismissAllCancellationReviews atomically
      await act(async () => result.current.undoLastAction());
      expect(
        result.current.derived.queues.prerequisite_canceled_review[0]?.review_ids,
      ).toHaveLength(2);

      saveSpy.mockClear();
      const allOk = await act(async () => result.current.dismissAllCancellationReviews("dep_task"));
      expect(allOk).toBe(true);
      expect(saveSpy).toHaveBeenCalledTimes(1);
      expect(result.current.derived.queues.prerequisite_canceled_review).toHaveLength(0);
    });
  });

  describe("AC-4: Focus sessionStorage persistence, stale-ID pruning & filterFocusToSpace", () => {
    it("prunes stale filter IDs on load, persists updates, and filterFocusToSpace preserves sortMode & closes drawer on mobile", async () => {
      const storage = createCasaOpsMemoryStorage();
      let g = createEmptyGraph();
      g = unwrap(
        createSpace(g, { id: "space_kitchen", title: "Kitchen" }, { now: FIXED_NOW }),
      ).graph;
      g = unwrap(createTask(g, { id: "task_k", title: "Paint Wall" }, { now: FIXED_NOW })).graph;
      g = unwrap(addInSpace(g, "task_k", "space_kitchen")).graph;
      await seedStorage(storage, g);

      window.sessionStorage.setItem(
        FOCUS_SESSION_STORAGE_KEY,
        JSON.stringify({
          doNow: {
            executionTypes: ["diy"],
            spaceIds: ["space_kitchen", "space_deleted"],
            bundleIds: ["bundle_deleted"],
            contactIds: [],
            priorities: ["P0"],
            highImpactOnly: true,
            sortMode: "most_unlocks_first",
          },
        }),
      );

      setViewportMatchMedia(false); // mobile

      const { result } = renderHook(() => useCasaOpsApp(), {
        wrapper: createWrapper({
          storage,
          clock: () => FIXED_NOW,
          localDateClock: () => FIXED_TODAY,
        }),
      });

      await waitFor(() => expect(result.current.bootStatus).toBe("volatile_ready"));

      // Stale IDs pruned automatically
      expect(result.current.focusSession.doNow.spaceIds).toEqual(["space_kitchen"]);
      expect(result.current.focusSession.doNow.bundleIds).toEqual([]);
      expect(result.current.focusSession.doNow.sortMode).toBe("most_unlocks_first");

      // Navigate to waiting & open inspect drawer, then call filterFocusToSpace
      act(() => {
        result.current.navigateFocusSegment("waiting");
        result.current.inspectEntity("space_kitchen");
      });
      expect(result.current.route.focusSegment).toBe("waiting");
      expect(result.current.route.inspectId).toBe("space_kitchen");

      act(() => {
        result.current.filterFocusToSpace("space_kitchen");
      });

      expect(result.current.route.pillar).toBe("focus");
      expect(result.current.route.focusSegment).toBe("do-now");
      expect(result.current.route.inspectId).toBeNull(); // closed on mobile
      expect(result.current.focusSession.doNow).toEqual({
        executionTypes: [],
        spaceIds: ["space_kitchen"],
        bundleIds: [],
        contactIds: [],
        priorities: [],
        highImpactOnly: false,
        sortMode: "most_unlocks_first",
      });

      // Persisted to sessionStorage
      const savedSession = JSON.parse(
        window.sessionStorage.getItem(FOCUS_SESSION_STORAGE_KEY) ?? "{}",
      );
      expect(savedSession.doNow.spaceIds).toEqual(["space_kitchen"]);
      expect(savedSession.doNow.sortMode).toBe("most_unlocks_first");
    });
  });

  describe("AC-5: Atomic multi-target updateCheckInDates", () => {
    it("updates task and pushed gate follow_up_date in one atomic save", async () => {
      const storage = createCasaOpsMemoryStorage();
      let g = createEmptyGraph();
      g = unwrap(
        createTask(
          g,
          { id: "task_wait", title: "Chase Permit", ball_in_court: "external" },
          { now: FIXED_NOW },
        ),
      ).graph;
      g = unwrap(
        createGate(
          g,
          { id: "gate_permit", title: "Permit Gate", ball_in_court: "external" },
          { now: FIXED_NOW },
        ),
      ).graph;
      await seedStorage(storage, g);

      const saveSpy = vi.spyOn(storage, "save");

      const { result } = renderHook(() => useCasaOpsApp(), {
        wrapper: createWrapper({
          storage,
          clock: () => FIXED_NOW,
          localDateClock: () => FIXED_TODAY,
        }),
      });

      await waitFor(() => expect(result.current.bootStatus).toBe("volatile_ready"));
      saveSpy.mockClear();

      const updated = await act(async () =>
        result.current.updateCheckInDates(
          [
            { id: "task_wait", entityType: "task" },
            { id: "gate_permit", entityType: "gate" },
          ],
          "2026-10-22",
        ),
      );

      expect(updated).toBe(true);
      expect(saveSpy).toHaveBeenCalledTimes(1);
      expect(result.current.graph.tasks.task_wait?.follow_up_date).toBe("2026-10-22");
      expect(result.current.graph.gates.gate_permit?.follow_up_date).toBe("2026-10-22");

      await act(async () => result.current.undoLastAction());
      expect(result.current.graph.tasks.task_wait?.follow_up_date).toBeNull();
      expect(result.current.graph.gates.gate_permit?.follow_up_date).toBeNull();
    });
  });

  describe("AC-7: 1-tap mutations, promotions, sequential refinement Undo anchor & external sync", () => {
    it("keeps undoSnapshot anchored before Hand Off across sequential [+2d] and [+ Note] refinements", async () => {
      const storage = createCasaOpsMemoryStorage();
      const g = unwrap(
        createTask(
          createEmptyGraph(),
          { id: "task_quotes", title: "Request Quotes", ball_in_court: "me" },
          { now: FIXED_NOW },
        ),
      ).graph;
      await seedStorage(storage, g);

      const { result } = renderHook(() => useCasaOpsApp(), {
        wrapper: createWrapper({
          storage,
          clock: () => FIXED_NOW,
          localDateClock: () => FIXED_TODAY,
        }),
      });

      await waitFor(() => expect(result.current.bootStatus).toBe("volatile_ready"));

      // Step 1: Hand Off
      const handed = await act(async () => result.current.handOffEntity("task_quotes"));
      expect(handed).toBe(true);
      expect(result.current.graph.tasks.task_quotes?.ball_in_court).toBe("external");
      expect(result.current.refinement?.showDatePresets).toBe(true);
      expect(result.current.refinement?.showNoteAction).toBe(true);
      const originalUndoLabel = result.current.refinement?.undoLabel;
      expect(originalUndoLabel).toContain("Hand off");

      // Step 2: Set Check-In Date (+2d) preserving refinement chain
      const dateOk = await act(async () =>
        result.current.updateCheckInDates(
          [{ id: "task_quotes", entityType: "task" }],
          "2026-10-17",
          { preserveRefinementChain: true },
        ),
      );
      expect(dateOk).toBe(true);
      expect(result.current.graph.tasks.task_quotes?.follow_up_date).toBe("2026-10-17");
      expect(result.current.refinement?.undoLabel).toBe(originalUndoLabel);

      // Step 3: Add Note in same Refinement Bar session
      const noteOk = await act(async () =>
        result.current.addNoteToEntity("task_quotes", "Sent specs by email"),
      );
      expect(noteOk).toBe(true);
      expect(result.current.graph.timeline.some((entry) => entry.kind === "note")).toBe(true);
      expect(result.current.refinement?.undoLabel).toBe(originalUndoLabel);

      // Single Undo must revert Hand Off + Check-In Date + Note back to pre-Hand-Off state
      const undone = await act(async () => result.current.undoLastAction());
      expect(undone).toBe(true);
      expect(result.current.graph.tasks.task_quotes?.ball_in_court).toBe("me");
      expect(result.current.graph.tasks.task_quotes?.follow_up_date).toBeNull();
      expect(result.current.graph.timeline.some((entry) => entry.kind === "note")).toBe(false);
    });

    it("supports completeOrUnlock promotions, empty deliverable confirm guard, reopen auto_reopened_ids, defer/cancel impact dialogs, contacts, title edits, and fallback capture", async () => {
      const storage = createCasaOpsMemoryStorage();
      let g = createEmptyGraph();
      g = unwrap(createSpace(g, { id: "space_1", title: "Kitchen" }, { now: FIXED_NOW })).graph;
      g = unwrap(
        createContact(g, { id: "contact_1", name: "Alex Rivera" }, { now: FIXED_NOW }),
      ).graph;
      g = unwrap(
        createDeliverable(g, { id: "deliv_empty", title: "Empty Deliverable" }, { now: FIXED_NOW }),
      ).graph;
      g = unwrap(
        createDeliverable(
          g,
          { id: "deliv_full", title: "Lighting Deliverable" },
          { now: FIXED_NOW },
        ),
      ).graph;
      g = unwrap(
        createTask(
          g,
          { id: "task_step", title: "Install Lights", execution_type: "vendor" },
          { now: FIXED_NOW },
        ),
      ).graph;
      g = unwrap(addFulfills(g, "task_step", "deliv_full")).graph;
      g = unwrap(
        createTask(g, { id: "task_dep", title: "Inspect Lights" }, { now: FIXED_NOW }),
      ).graph;
      g = unwrap(addDependency(g, "task_dep", "task_step")).graph;
      await seedStorage(storage, g);

      const { result } = renderHook(() => useCasaOpsApp(), {
        wrapper: createWrapper({
          storage,
          clock: () => FIXED_NOW,
          localDateClock: () => FIXED_TODAY,
        }),
      });

      await waitFor(() => expect(result.current.bootStatus).toBe("volatile_ready"));

      // Empty deliverable triggers confirmation dialog instead of mutating
      const blockedComplete = await act(async () => result.current.completeOrUnlock("deliv_empty"));
      expect(blockedComplete).toBe(false);
      expect(result.current.pendingDialog).toEqual({
        kind: "empty_deliverable_done",
        entityId: "deliv_empty",
      });

      // Confirming with skipEmptyDeliverableConfirm completes it
      const confirmedEmpty = await act(async () =>
        result.current.completeOrUnlock("deliv_empty", { skipEmptyDeliverableConfirm: true }),
      );
      expect(confirmedEmpty).toBe(true);
      expect(result.current.pendingDialog).toBeNull();
      expect(result.current.graph.deliverables.deliv_empty?.status).toBe("done");

      // Deferring task_step has active impact (blocks task_dep & stalls deliv_full) -> opens DeferImpactDialog
      const deferAttempt = await act(async () => result.current.requestDeferEntity("task_step"));
      expect(deferAttempt).toBe(false);
      expect(result.current.pendingDialog?.kind).toBe("defer");

      // Canceling task_step has active dependent task_dep -> opens CancelImpactDialog
      const cancelAttempt = await act(async () => result.current.requestCancelEntity("task_step"));
      expect(cancelAttempt).toBe(false);
      expect(result.current.pendingDialog?.kind).toBe("cancel");
      act(() => result.current.closePendingDialog());

      // Completing task_step promotes deliv_full into refinement promotions
      const stepDone = await act(async () => result.current.completeOrUnlock("task_step"));
      expect(stepDone).toBe(true);
      expect(
        result.current.refinement?.promotions.some(
          (p) => p.kind === "complete_entity" && p.entityId === "deliv_full",
        ),
      ).toBe(true);

      // Complete deliv_full, then reopen task_step -> auto-reopens deliv_full
      await act(async () => result.current.completeOrUnlock("deliv_full"));
      expect(result.current.graph.deliverables.deliv_full?.status).toBe("done");

      const reopened = await act(async () => result.current.reopenEntity("task_step"));
      expect(reopened).toBe(true);
      expect(result.current.graph.deliverables.deliv_full?.status).toBe("in_progress");
      expect(result.current.refinement?.summary).toContain("Lighting Deliverable");

      // Link & unlink contact
      expect(
        await act(async () => result.current.linkContactToEntity("task_step", "contact_1")),
      ).toBe(true);
      expect(
        result.current.graph.edges.has_contact.some(
          (e) => e.entity_id === "task_step" && e.contact_id === "contact_1",
        ),
      ).toBe(true);
      expect(
        await act(async () => result.current.unlinkContactFromEntity("task_step", "contact_1")),
      ).toBe(true);
      expect(
        result.current.graph.edges.has_contact.some(
          (e) => e.entity_id === "task_step" && e.contact_id === "contact_1",
        ),
      ).toBe(false);

      // Inline title edit & validation
      expect(await act(async () => result.current.updateEntityTitle("task_step", "   "))).toBe(
        false,
      );
      expect(
        await act(async () =>
          result.current.updateEntityTitle("task_step", "Mount Ceiling Lights"),
        ),
      ).toBe(true);
      expect(result.current.graph.tasks.task_step?.title).toBe("Mount Ceiling Lights");

      // Take turn clears follow_up_date
      await act(async () => result.current.handOffEntity("task_step"));
      await act(async () =>
        result.current.updateCheckInDates([{ id: "task_step", entityType: "task" }], "2026-10-20"),
      );
      expect(result.current.graph.tasks.task_step?.follow_up_date).toBe("2026-10-20");
      await act(async () => result.current.takeTurnEntity("task_step"));
      expect(result.current.graph.tasks.task_step?.ball_in_court).toBe("me");
      expect(result.current.graph.tasks.task_step?.follow_up_date).toBeNull();
    });

    it("clears only undoSnapshot on external SNAPSHOT_UPDATED while keeping open note/capture drafts intact", async () => {
      const inner = createCasaOpsMemoryStorage();
      let g = createEmptyGraph();
      g = unwrap(createTask(g, { id: "task_1", title: "Task One" }, { now: FIXED_NOW })).graph;
      g = unwrap(createTask(g, { id: "task_2", title: "Task Two" }, { now: FIXED_NOW })).graph;
      await seedStorage(inner, g);

      const { adapter, emit } = createSubscribableAdapterWrapper(inner);

      const { result } = renderHook(() => useCasaOpsApp(), {
        wrapper: createWrapper({
          storage: adapter,
          clock: () => FIXED_NOW,
          localDateClock: () => FIXED_TODAY,
        }),
      });

      await waitFor(() => expect(result.current.bootStatus).toBe("volatile_ready"));

      // Hand off task_1 (opens Refinement Bar with note action + undo) and open capture modal
      await act(async () => result.current.handOffEntity("task_1"));
      act(() => {
        result.current.openCapture({ initialEntityType: "task" });
        result.current.inspectEntity("task_2");
      });
      expect(result.current.refinement?.canUndo).toBe(true);
      expect(result.current.captureContext).not.toBeNull();

      // Another tab saves a graph without task_2 (task_1 still exists)
      const remoteGraph = unwrap(
        createTask(
          createEmptyGraph(),
          { id: "task_1", title: "Task One Remote", ball_in_court: "external" },
          { now: FIXED_NOW },
        ),
      ).graph;
      const rev = await seedStorage(inner, remoteGraph);

      act(() => {
        emit({
          type: "SNAPSHOT_UPDATED",
          source_tab_id: "other-tab",
          revision: rev,
          cause: "save",
        });
      });

      await waitFor(() => expect(result.current.graph.tasks.task_1?.title).toBe("Task One Remote"));
      // Undo is cleared, but refinement bar (note draft host) and capture modal remain open
      expect(result.current.refinement?.canUndo).toBe(false);
      expect(result.current.refinement?.targetEntityId).toBe("task_1");
      expect(result.current.captureContext).not.toBeNull();
      // Deleted entity pruned from drawer stack
      expect(result.current.route.inspectId).toBeNull();
    });
  });

  describe("AC-10: Export, 4-step Import commit, Rollback & Clear with REVISION_CONFLICT", () => {
    it("exports JSON backup and handles metadata_updated === false non-blockingly", async () => {
      const inner = createCasaOpsMemoryStorage({
        clock: () => FIXED_NOW,
        localDateClock: () => FIXED_TODAY,
      });
      const g = unwrap(
        createTask(createEmptyGraph(), { id: "task_e", title: "Export Me" }, { now: FIXED_NOW }),
      ).graph;
      await seedStorage(inner, g);

      const { adapter } = createSubscribableAdapterWrapper(inner, {
        exportJson: async (options) => {
          const res = await inner.exportJson(options);
          if (!res.ok) return res;
          return ok({ ...res.value, metadata_updated: false });
        },
      });
      const downloadSpy = vi.fn();

      const { result } = renderHook(() => useCasaOpsApp(), {
        wrapper: createWrapper({
          storage: adapter,
          clock: () => FIXED_NOW,
          localDateClock: () => FIXED_TODAY,
          downloadFile: downloadSpy,
        }),
      });

      await waitFor(() => expect(result.current.bootStatus).toBe("volatile_ready"));
      const exported = await act(async () => result.current.exportBackupJson());

      expect(exported).toBe(true);
      expect(downloadSpy).toHaveBeenCalledTimes(1);
      expect(result.current.refinement?.summary).toContain("Backup downloaded");
    });

    it("commits import with safety export first, clears demo flag, offers rollback confirmation after post-import edits, and handles REVISION_CONFLICT", async () => {
      const storage = createCasaOpsMemoryStorage({
        clock: () => FIXED_NOW,
        localDateClock: () => FIXED_TODAY,
      });
      const downloadSpy = vi.fn();

      const { result } = renderHook(() => useCasaOpsApp(), {
        wrapper: createWrapper({
          storage,
          clock: () => FIXED_NOW,
          localDateClock: () => FIXED_TODAY,
          downloadFile: downloadSpy,
        }),
      });

      await waitFor(() => expect(result.current.bootStatus).toBe("volatile_empty"));

      // Load sample household first
      await act(async () => result.current.loadSampleHousehold());
      expect(result.current.isDemoActive).toBe(true);
      const preImportRevision = result.current.revision;

      // Build incoming JSON backup
      const incomingGraph = unwrap(
        createTask(
          createEmptyGraph(),
          { id: "task_imported", title: "Imported Task" },
          { now: FIXED_NOW },
        ),
      ).graph;
      const incomingJson = JSON.stringify(createSnapshotEnvelope(incomingGraph, FIXED_NOW));

      // Stale revision triggers REVISION_CONFLICT reload + alert
      const conflictRes = await act(async () =>
        result.current.commitImportJson(incomingJson, {
          expectedRevision: preImportRevision + 99,
          exportCurrentFirst: false,
        }),
      );
      expect(conflictRes.ok).toBe(false);
      if (!conflictRes.ok) {
        expect(conflictRes.error.code).toBe("REVISION_CONFLICT");
      }
      expect(result.current.errorNotice).toContain("another tab");

      // Valid commit with safety backup enabled
      const commitRes = await act(async () =>
        result.current.commitImportJson(incomingJson, {
          expectedRevision: result.current.revision,
          exportCurrentFirst: true,
        }),
      );
      expect(commitRes).toEqual({ ok: true, preImportBackupSaved: true });
      expect(downloadSpy).toHaveBeenCalledTimes(1);
      expect(result.current.isDemoActive).toBe(false);
      expect(window.localStorage.getItem(DEMO_FLAG_STORAGE_KEY)).toBeNull();
      expect(result.current.graph.tasks.task_imported?.title).toBe("Imported Task");
      expect(
        result.current.refinement?.promotions.some((p) => p.kind === "restore_pre_import"),
      ).toBe(true);

      // Make a post-import edit so unexported_change_count > 0
      await act(async () =>
        result.current.updateEntityTitle("task_imported", "Edited Post-Import"),
      );

      // Requesting rollback opens confirmation dialog instead of silently discarding post-import edits
      const immediateRollback = await act(async () =>
        result.current.requestRestorePreImportBackup(),
      );
      expect(immediateRollback).toBe(false);
      expect(result.current.pendingDialog?.kind).toBe("rollback");

      // Confirming rollback restores previous data
      const restored = await act(async () => result.current.confirmRestorePreImportBackup());
      expect(restored).toBe(true);
      expect(result.current.graph.tasks.task_imported).toBeUndefined();
      expect(result.current.preImportBackup?.kind).toBe("post_restore_redo");
    });

    it("handles REVISION_CONFLICT on clear and returns to empty on confirmed clear", async () => {
      const inner = createCasaOpsMemoryStorage();
      const g = unwrap(
        createTask(createEmptyGraph(), { id: "task_c", title: "Clear Me" }, { now: FIXED_NOW }),
      ).graph;
      await seedStorage(inner, g);

      let failClearOnce = true;
      const { adapter } = createSubscribableAdapterWrapper(inner, {
        clear: async (options) => {
          if (failClearOnce) {
            failClearOnce = false;
            return err({ code: "REVISION_CONFLICT", message: "Stale revision" });
          }
          return inner.clear(options);
        },
      });

      const { result } = renderHook(() => useCasaOpsApp(), {
        wrapper: createWrapper({
          storage: adapter,
          clock: () => FIXED_NOW,
          localDateClock: () => FIXED_TODAY,
        }),
      });

      await waitFor(() => expect(result.current.bootStatus).toBe("volatile_ready"));

      act(() => result.current.requestClearLocalData());
      expect(result.current.pendingDialog?.kind).toBe("clear_all");

      // First confirm hits REVISION_CONFLICT
      const firstClear = await act(async () => result.current.confirmClearLocalData());
      expect(firstClear).toBe(false);
      expect(result.current.errorNotice).toContain("Another tab");

      // Second confirm succeeds
      const secondClear = await act(async () => result.current.confirmClearLocalData());
      expect(secondClear).toBe(true);
      expect(result.current.isEmpty).toBe(true);
      expect(result.current.bootStatus).toBe("volatile_empty");
    });
  });

  describe("AC-11: QUOTA_EXCEEDED dirty-state guard & external overwrite blocking", () => {
    it("protects unsaved edits on QUOTA_EXCEEDED, blocks external SNAPSHOT_UPDATED overwrite, and supports download/retry/discard", async () => {
      const inner = createCasaOpsMemoryStorage();
      const g = unwrap(
        createTask(
          createEmptyGraph(),
          { id: "task_q", title: "Initial Title" },
          { now: FIXED_NOW },
        ),
      ).graph;
      await seedStorage(inner, g);

      let simulateQuotaExceeded = true;
      const { adapter, emit } = createSubscribableAdapterWrapper(inner, {
        save: async (snapshot, options) => {
          if (simulateQuotaExceeded) {
            return err({ code: "QUOTA_EXCEEDED", message: "Quota exceeded" });
          }
          return inner.save(snapshot, options);
        },
      });
      const downloadSpy = vi.fn();

      const { result } = renderHook(() => useCasaOpsApp(), {
        wrapper: createWrapper({
          storage: adapter,
          clock: () => FIXED_NOW,
          localDateClock: () => FIXED_TODAY,
          downloadFile: downloadSpy,
        }),
      });

      await waitFor(() => expect(result.current.bootStatus).toBe("volatile_ready"));

      // Edit triggers QUOTA_EXCEEDED -> enters unsavedState while preserving visible edit
      const saved = await act(async () =>
        result.current.updateEntityTitle("task_q", "Unsaved Local Edit"),
      );
      expect(saved).toBe(false);
      expect(result.current.unsavedState).not.toBeNull();
      expect(result.current.unsavedState?.pendingRemoteRevision).toBeNull();
      expect(result.current.graph.tasks.task_q?.title).toBe("Unsaved Local Edit");

      // External SNAPSHOT_UPDATED must NOT silently overwrite unsavedState; records pendingRemoteRevision instead
      act(() => {
        emit({
          type: "SNAPSHOT_UPDATED",
          source_tab_id: "remote-tab",
          revision: 42,
          cause: "save",
        });
      });
      expect(result.current.unsavedState?.pendingRemoteRevision).toBe(42);
      expect(result.current.graph.tasks.task_q?.title).toBe("Unsaved Local Edit");

      // Download unsaved backup works immediately
      let downloaded = false;
      act(() => {
        downloaded = result.current.downloadUnsavedBackup();
      });
      expect(downloaded).toBe(true);
      expect(downloadSpy).toHaveBeenCalledTimes(1);
      expect(downloadSpy.mock.calls[0]?.[0]).toBe("casaops-backup-2026-10-15.json");
      expect(downloadSpy.mock.calls[0]?.[1]).toContain("Unsaved Local Edit");

      // Retry save succeeds once quota is freed
      simulateQuotaExceeded = false;
      const retried = await act(async () => result.current.retrySaveUnsaved());
      expect(retried).toBe(true);
      expect(result.current.unsavedState).toBeNull();
      expect(result.current.graph.tasks.task_q?.title).toBe("Unsaved Local Edit");

      // Also verify discard flow
      simulateQuotaExceeded = true;
      await act(async () => result.current.updateEntityTitle("task_q", "Will Be Discarded"));
      expect(result.current.unsavedState).not.toBeNull();

      act(() => result.current.requestDiscardUnsaved());
      expect(result.current.pendingDialog?.kind).toBe("discard_unsaved");

      const discarded = await act(async () => result.current.confirmDiscardUnsaved());
      expect(discarded).toBe(true);
      expect(result.current.unsavedState).toBeNull();
      expect(result.current.graph.tasks.task_q?.title).toBe("Unsaved Local Edit");
    });
  });

  describe("AC-12: Sample Household Demo flag & clearSampleData", () => {
    it("clears unmodified demo without confirmation and requests confirmation after edits", async () => {
      const storage = createCasaOpsMemoryStorage({
        clock: () => FIXED_NOW,
        localDateClock: () => FIXED_TODAY,
      });

      const { result } = renderHook(() => useCasaOpsApp(), {
        wrapper: createWrapper({
          storage,
          clock: () => FIXED_NOW,
          localDateClock: () => FIXED_TODAY,
        }),
      });

      await waitFor(() => expect(result.current.bootStatus).toBe("volatile_empty"));

      // Load sample household
      const loaded = await act(async () => result.current.loadSampleHousehold());
      expect(loaded).toBe(true);
      expect(result.current.isDemoActive).toBe(true);
      expect(result.current.isUnmodifiedDemo).toBe(true);
      expect(window.localStorage.getItem(DEMO_FLAG_STORAGE_KEY)).toBe(
        JSON.stringify({ revision: result.current.revision }),
      );

      // Clear unmodified demo skips confirmation dialog
      const cleared = await act(async () => result.current.clearSampleData());
      expect(cleared).toBe(true);
      expect(result.current.pendingDialog).toBeNull();
      expect(result.current.isEmpty).toBe(true);
      expect(result.current.isDemoActive).toBe(false);
      expect(window.localStorage.getItem(DEMO_FLAG_STORAGE_KEY)).toBeNull();

      // Load again, make an edit -> isUnmodifiedDemo becomes false -> clearSampleData opens confirmation
      await act(async () => result.current.loadSampleHousehold());
      const firstTaskId = Object.keys(result.current.graph.tasks)[0];
      expect(firstTaskId).toBeDefined();
      if (firstTaskId !== undefined) {
        await act(async () =>
          result.current.updateEntityTitle(firstTaskId, "Customized Demo Task"),
        );
      }
      expect(result.current.isDemoActive).toBe(true);
      expect(result.current.isUnmodifiedDemo).toBe(false);

      const skipped = await act(async () => result.current.clearSampleData());
      expect(skipped).toBe(false);
      expect(result.current.pendingDialog?.kind).toBe("clear_all");
    });

    it("refreshes metadata cleanly on external METADATA_UPDATED without disturbing refinement", async () => {
      const inner = createCasaOpsMemoryStorage({
        clock: () => FIXED_NOW,
        localDateClock: () => FIXED_TODAY,
      });
      const g = unwrap(
        createTask(createEmptyGraph(), { id: "task_m", title: "Meta Task" }, { now: FIXED_NOW }),
      ).graph;
      await seedStorage(inner, g);

      const updatedMeta: BackupMetadata = {
        revision: 1,
        first_modified_at: FIXED_NOW,
        last_modified_at: FIXED_NOW,
        last_exported_at: FIXED_NOW,
        unexported_change_count: 0,
        nudge_dismissed_at: null,
        nudge_dismissed_change_count: null,
        payload_checksum: "abc",
      };
      const { adapter, emit } = createSubscribableAdapterWrapper(inner, {
        getMetadata: async () => ok(updatedMeta),
      });

      const { result } = renderHook(() => useCasaOpsApp(), {
        wrapper: createWrapper({
          storage: adapter,
          clock: () => FIXED_NOW,
          localDateClock: () => FIXED_TODAY,
        }),
      });

      await waitFor(() => expect(result.current.bootStatus).toBe("volatile_ready"));
      await act(async () => result.current.handOffEntity("task_m"));
      expect(result.current.refinement?.canUndo).toBe(true);

      act(() => {
        emit({
          type: "METADATA_UPDATED",
          source_tab_id: "other-tab",
          revision: 1,
          cause: "export",
        });
      });

      await waitFor(() => expect(result.current.meta.last_exported_at).toBe(FIXED_NOW));
      expect(result.current.refinement?.canUndo).toBe(true);
    });
  });

  describe("Additional behavioral edge cases & resilience paths", () => {
    it("emits TransitionStatusOutput promotions for parent task, gate unlock with open advances, and returned-to-leaf parent cancel", async () => {
      const storage = createCasaOpsMemoryStorage({
        clock: () => FIXED_NOW,
        localDateClock: () => FIXED_TODAY,
      });
      let g = createEmptyGraph();
      g = unwrap(createTask(g, { id: "parent_t", title: "Parent Task" }, { now: FIXED_NOW })).graph;
      g = unwrap(
        createTask(
          g,
          { id: "child_1", title: "Child Step", parent_id: "parent_t" },
          { now: FIXED_NOW },
        ),
      ).graph;
      g = unwrap(
        createTask(g, { id: "parent_cancel", title: "Cancelable Parent" }, { now: FIXED_NOW }),
      ).graph;
      g = unwrap(
        createTask(
          g,
          { id: "child_cancel", title: "Only Child", parent_id: "parent_cancel" },
          { now: FIXED_NOW },
        ),
      ).graph;
      g = unwrap(
        createGate(
          g,
          { id: "gate_open_adv", title: "Vendor Approval", ball_in_court: "external" },
          { now: FIXED_NOW },
        ),
      ).graph;
      await seedStorage(storage, g);

      const { result } = renderHook(() => useCasaOpsApp(), {
        wrapper: createWrapper({
          storage,
          clock: () => FIXED_NOW,
          localDateClock: () => FIXED_TODAY,
        }),
      });

      await waitFor(() => expect(result.current.bootStatus).toBe("volatile_ready"));

      // Completing only child promotes parent task ("Mark Parent Done")
      expect(await act(async () => result.current.completeOrUnlock("child_1"))).toBe(true);
      expect(
        result.current.refinement?.promotions.some(
          (p) => p.kind === "complete_entity" && p.entityId === "parent_t",
        ),
      ).toBe(true);

      // Zero-friction cancel of child_cancel (0 direct dependents) returns parent_cancel to leaf
      expect(await act(async () => result.current.requestCancelEntity("child_cancel"))).toBe(true);
      expect(
        result.current.refinement?.promotions.some(
          (p) => p.kind === "add_step" && p.entityId === "parent_cancel",
        ),
      ).toBe(true);
      expect(
        result.current.refinement?.promotions.some(
          (p) => p.kind === "cancel_entity" && p.entityId === "parent_cancel",
        ),
      ).toBe(true);

      // Zero-friction defer of standalone task (no active impact) defers immediately
      expect(await act(async () => result.current.requestDeferEntity("parent_cancel"))).toBe(true);
      expect(result.current.graph.tasks.parent_cancel?.status).toBe("deferred");

      // Unlocking gate_open_adv succeeds and can be reopened
      expect(await act(async () => result.current.completeOrUnlock("gate_open_adv"))).toBe(true);
      expect(result.current.graph.gates.gate_open_adv?.status).toBe("unlocked");
      expect(await act(async () => result.current.reopenEntity("gate_open_adv"))).toBe(true);
      expect(result.current.graph.gates.gate_open_adv?.status).toBe("locked");
    });

    it("updates titles across all 6 entity types, creates deliverable/gate fallback entities, and supports desktop filterFocusToSpace and drawer stack controls", async () => {
      const storage = createCasaOpsMemoryStorage({
        clock: () => FIXED_NOW,
        localDateClock: () => FIXED_TODAY,
      });
      setViewportMatchMedia(true); // desktop

      let g = createEmptyGraph();
      g = unwrap(createSpace(g, { id: "sp_1", title: "Old Space" }, { now: FIXED_NOW })).graph;
      g = unwrap(
        createDeliverable(g, { id: "dl_1", title: "Old Deliverable" }, { now: FIXED_NOW }),
      ).graph;
      g = unwrap(createGate(g, { id: "gt_1", title: "Old Gate" }, { now: FIXED_NOW })).graph;
      g = unwrap(createContact(g, { id: "ct_1", name: "Old Contact" }, { now: FIXED_NOW })).graph;
      await seedStorage(storage, g);

      const { result } = renderHook(() => useCasaOpsApp(), {
        wrapper: createWrapper({
          storage,
          clock: () => FIXED_NOW,
          localDateClock: () => FIXED_TODAY,
        }),
      });

      await waitFor(() => expect(result.current.bootStatus).toBe("volatile_ready"));

      expect(await act(async () => result.current.updateEntityTitle("sp_1", "New Space"))).toBe(
        true,
      );
      expect(
        await act(async () => result.current.updateEntityTitle("dl_1", "New Deliverable")),
      ).toBe(true);
      expect(await act(async () => result.current.updateEntityTitle("gt_1", "New Gate"))).toBe(
        true,
      );
      expect(await act(async () => result.current.updateEntityTitle("ct_1", "New Contact"))).toBe(
        true,
      );
      expect(result.current.graph.spaces.sp_1?.title).toBe("New Space");
      expect(result.current.graph.deliverables.dl_1?.title).toBe("New Deliverable");
      expect(result.current.graph.gates.gt_1?.title).toBe("New Gate");
      expect(result.current.graph.contacts.ct_1?.name).toBe("New Contact");

      // Drawer stack & UI toggles
      act(() => {
        result.current.inspectEntity("sp_1", "contacts");
        result.current.pushInspectEntity("dl_1", "blocks-unlocks");
      });
      expect(result.current.drawerStack).toEqual(["sp_1", "dl_1"]);
      expect(result.current.drawerScrollTarget).toBe("blocks-unlocks");

      act(() => {
        result.current.clearDrawerScrollTarget();
        result.current.popInspectEntity();
      });
      expect(result.current.drawerScrollTarget).toBeNull();

      // Desktop filterFocusToSpace keeps drawer open
      act(() => {
        result.current.inspectEntity("sp_1");
        result.current.filterFocusToSpace("sp_1");
      });
      expect(result.current.route.inspectId).toBe("sp_1");

      // Modal & notice toggles
      act(() => {
        result.current.openQuickSearch({ focusRecentlyCompleted: true });
        result.current.openImportModal();
        result.current.dismissDemoBanner();
        result.current.dismissRefinement();
        result.current.dismissErrorNotice();
      });
      expect(result.current.quickSearchOpen).toBe(true);
      expect(result.current.quickSearchOptions.focusRecentlyCompleted).toBe(true);
      expect(result.current.importModalOpen).toBe(true);
      expect(result.current.isDemoBannerDismissed).toBe(true);
      expect(result.current.refinement).toBeNull();

      act(() => {
        result.current.closeQuickSearch();
        result.current.closeImportModal();
        result.current.closeCapture();
      });
      expect(result.current.quickSearchOpen).toBe(false);
      expect(result.current.importModalOpen).toBe(false);
    });

    it("handles domain errors, REVISION_CONFLICT on mutation & retrySaveUnsaved, aborted safety export, raw recovery export, nudge dismissal, and default volatile fallback", async () => {
      const inner = createCasaOpsMemoryStorage({
        clock: () => FIXED_NOW,
        localDateClock: () => FIXED_TODAY,
      });
      let g = createEmptyGraph();
      g = unwrap(createTask(g, { id: "t_prereq", title: "Prereq" }, { now: FIXED_NOW })).graph;
      g = unwrap(createTask(g, { id: "t_blocked", title: "Blocked" }, { now: FIXED_NOW })).graph;
      g = unwrap(addDependency(g, "t_blocked", "t_prereq")).graph;
      await seedStorage(inner, g);

      let saveMode: "ok" | "conflict" | "quota" | "too_large" = "ok";
      let failExport = false;
      const { adapter } = createSubscribableAdapterWrapper(inner, {
        save: async (snapshot, options) => {
          if (saveMode === "conflict") {
            return err({
              code: "REVISION_CONFLICT",
              message: "Conflict",
              actual_revision: 9,
            });
          }
          if (saveMode === "quota") {
            return err({ code: "QUOTA_EXCEEDED", message: "Full" });
          }
          if (saveMode === "too_large") {
            return err({ code: "PAYLOAD_TOO_LARGE", message: "Payload exceeds max bytes" });
          }
          return inner.save(snapshot, options);
        },
        exportJson: async (options) => {
          if (failExport) {
            return err({ code: "TRANSACTION_ABORTED", message: "Export failed" });
          }
          return inner.exportJson(options);
        },
      });
      const downloadSpy = vi.fn();

      const { result } = renderHook(() => useCasaOpsApp(), {
        wrapper: createWrapper({
          storage: adapter,
          clock: () => FIXED_NOW,
          localDateClock: () => FIXED_TODAY,
          downloadFile: downloadSpy,
        }),
      });

      await waitFor(() => expect(result.current.bootStatus).toBe("volatile_ready"));

      // Domain error (completing blocked task) sets errorNotice without writing
      expect(await act(async () => result.current.completeOrUnlock("t_blocked"))).toBe(false);
      expect(result.current.errorNotice).not.toBeNull();

      // REVISION_CONFLICT during mutation rolls back and notifies
      saveMode = "conflict";
      expect(await act(async () => result.current.completeOrUnlock("t_prereq"))).toBe(false);
      expect(result.current.errorNotice).toContain("Another tab");

      // PAYLOAD_TOO_LARGE rolls back and notifies
      saveMode = "too_large";
      expect(await act(async () => result.current.completeOrUnlock("t_prereq"))).toBe(false);
      expect(result.current.errorNotice).toContain("Payload exceeds max bytes");

      // QUOTA_EXCEEDED followed by REVISION_CONFLICT on retrySaveUnsaved keeps unsavedState intact
      saveMode = "quota";
      expect(
        await act(async () => result.current.updateEntityTitle("t_prereq", "Dirty Title")),
      ).toBe(false);
      expect(result.current.unsavedState).not.toBeNull();

      saveMode = "conflict";
      expect(await act(async () => result.current.retrySaveUnsaved())).toBe(false);
      expect(result.current.unsavedState?.pendingRemoteRevision).toBe(9);
      expect(result.current.graph.tasks.t_prereq?.title).toBe("Dirty Title");

      // Discard dirty state & test export failure aborting commitImportJson
      await act(async () => result.current.confirmDiscardUnsaved());
      saveMode = "ok";
      failExport = true;
      const incomingJson = JSON.stringify(createSnapshotEnvelope(createEmptyGraph(), FIXED_NOW));
      const preview = await act(async () => result.current.previewImportJson(incomingJson));
      expect(preview.ok).toBe(true);

      const abortedImport = await act(async () =>
        result.current.commitImportJson(incomingJson, {
          expectedRevision: result.current.revision,
          exportCurrentFirst: true,
        }),
      );
      expect(abortedImport.ok).toBe(false);

      // Export raw recovery, dismiss backup nudge, reloadFromStorage
      failExport = false;
      expect(await act(async () => result.current.exportRawRecoveryJson())).toBe(true);
      expect(downloadSpy).toHaveBeenCalled();
      await act(async () => result.current.dismissBackupNudge());
      await act(async () => result.current.reloadFromStorage());
      expect(result.current.meta.nudge_dismissed_at).toBe(FIXED_NOW);

      // Immediate rollback without confirmation when unexported_change_count === 0
      const committed = await act(async () =>
        result.current.commitImportJson(incomingJson, {
          expectedRevision: result.current.revision,
          exportCurrentFirst: false,
        }),
      );
      expect(committed.ok).toBe(true);
      expect(await act(async () => result.current.requestRestorePreImportBackup())).toBe(true);
      expect(result.current.graph.tasks.t_prereq).toBeDefined();
    });

    it("falls back to default in-memory storage when fallbackStorageFactory is omitted and clears recovery_corrupt without expected_revision", async () => {
      const inner = createCasaOpsMemoryStorage();
      const { adapter: unavailableAdapter } = createSubscribableAdapterWrapper(inner, {
        persistence_mode: "persistent",
        load: async () => err({ code: "STORAGE_UNAVAILABLE", message: "No IDB" }),
      });

      const { result: resFallback, unmount } = renderHook(() => useCasaOpsApp(), {
        wrapper: createWrapper({
          storage: unavailableAdapter,
          clock: () => FIXED_NOW,
          localDateClock: () => FIXED_TODAY,
        }),
      });
      await waitFor(() => expect(resFallback.current.bootStatus).toBe("volatile_empty"));
      unmount();

      // Recovery corrupt clear calls clear() without expected_revision
      let isCorrupt = true;
      const clearSpy = vi.fn(async (options?: { readonly expected_revision?: number }) => {
        expect(options).toBeUndefined();
        isCorrupt = false;
        return inner.clear();
      });
      const { adapter: corruptAdapter } = createSubscribableAdapterWrapper(inner, {
        persistence_mode: "persistent",
        load: async () =>
          isCorrupt
            ? err({ code: "CORRUPT_STORED_DATA", message: "Corrupt record" })
            : inner.load(),
        clear: clearSpy,
      });

      const { result: resCorrupt } = renderHook(() => useCasaOpsApp(), {
        wrapper: createWrapper({
          storage: corruptAdapter,
          clock: () => FIXED_NOW,
          localDateClock: () => FIXED_TODAY,
        }),
      });
      await waitFor(() => expect(resCorrupt.current.bootStatus).toBe("recovery_corrupt"));
      expect(await act(async () => resCorrupt.current.confirmClearLocalData())).toBe(true);
      expect(clearSpy).toHaveBeenCalledTimes(1);
    });

    it("does not advance revision or overwrite unsavedState on REVISION_CONFLICT or reloadFromStorage while unsavedState is active", async () => {
      const inner = createCasaOpsMemoryStorage({
        clock: () => FIXED_NOW,
        localDateClock: () => FIXED_TODAY,
      });
      const initialGraph = unwrap(
        createTask(createEmptyGraph(), { id: "t_dirty", title: "Base Title" }, { now: FIXED_NOW }),
      ).graph;
      const baseRevision = await seedStorage(inner, initialGraph);

      let saveMode: "quota" | "conflict" = "quota";
      const loadSpy = vi.fn<typeof inner.load>(() => inner.load());
      const saveSpy = vi.fn<typeof inner.save>(async (_snapshot, options) => {
        if (saveMode === "quota") {
          return err({ code: "QUOTA_EXCEEDED", message: "Quota full" });
        }
        return err({
          code: "REVISION_CONFLICT",
          message: "Remote tab wrote newer revision",
          ...(options?.expected_revision !== undefined
            ? { expected_revision: options.expected_revision }
            : {}),
          actual_revision: baseRevision + 5,
        });
      });

      const { adapter } = createSubscribableAdapterWrapper(inner, {
        load: loadSpy,
        save: saveSpy,
      });

      const { result } = renderHook(() => useCasaOpsApp(), {
        wrapper: createWrapper({
          storage: adapter,
          clock: () => FIXED_NOW,
          localDateClock: () => FIXED_TODAY,
        }),
      });

      await waitFor(() => expect(result.current.bootStatus).toBe("volatile_ready"));
      loadSpy.mockClear();

      // First edit hits QUOTA_EXCEEDED -> enters unsavedState
      expect(
        await act(async () => result.current.updateEntityTitle("t_dirty", "Dirty Edit 1")),
      ).toBe(false);
      expect(result.current.unsavedState).not.toBeNull();
      expect(result.current.revision).toBe(baseRevision);

      // Remote tab advances underlying storage revision
      const remoteGraph = unwrap(
        createTask(
          createEmptyGraph(),
          { id: "t_dirty", title: "Remote Tab Edit" },
          { now: FIXED_NOW },
        ),
      ).graph;
      await seedStorage(inner, remoteGraph);

      // Second local mutation while dirty hits REVISION_CONFLICT -> must NOT call load() or advance revision
      saveMode = "conflict";
      expect(
        await act(async () => result.current.updateEntityTitle("t_dirty", "Dirty Edit 2")),
      ).toBe(false);
      expect(loadSpy).not.toHaveBeenCalled();
      expect(result.current.revision).toBe(baseRevision);
      expect(result.current.unsavedState?.pendingRemoteRevision).toBe(baseRevision + 5);
      expect(result.current.graph.tasks.t_dirty?.title).toBe("Dirty Edit 2");

      // reloadFromStorage while dirty must also not advance revision
      await act(async () => result.current.reloadFromStorage());
      expect(loadSpy).not.toHaveBeenCalled();
      expect(result.current.revision).toBe(baseRevision);

      // Subsequent retrySaveUnsaved still sends original baseRevision, preventing silent remote overwrite
      saveSpy.mockClear();
      expect(await act(async () => result.current.retrySaveUnsaved())).toBe(false);
      expect(saveSpy).toHaveBeenCalledWith(
        expect.anything(),
        expect.objectContaining({ expected_revision: baseRevision }),
      );
    });

    it("exports unsavedState.graph directly in exportBackupJson without calling adapter.exportJson", async () => {
      const inner = createCasaOpsMemoryStorage({
        clock: () => FIXED_NOW,
        localDateClock: () => FIXED_TODAY,
      });
      const initialGraph = unwrap(
        createTask(
          createEmptyGraph(),
          { id: "t_exp", title: "Persisted Title" },
          { now: FIXED_NOW },
        ),
      ).graph;
      await seedStorage(inner, initialGraph);

      const exportJsonSpy = vi.fn<typeof inner.exportJson>((options) => inner.exportJson(options));
      const { adapter } = createSubscribableAdapterWrapper(inner, {
        save: async () => err({ code: "QUOTA_EXCEEDED", message: "Quota full" }),
        exportJson: exportJsonSpy,
      });
      const downloadSpy = vi.fn();

      const { result } = renderHook(() => useCasaOpsApp(), {
        wrapper: createWrapper({
          storage: adapter,
          clock: () => FIXED_NOW,
          localDateClock: () => FIXED_TODAY,
          downloadFile: downloadSpy,
        }),
      });

      await waitFor(() => expect(result.current.bootStatus).toBe("volatile_ready"));

      // Enter unsavedState
      expect(
        await act(async () => result.current.updateEntityTitle("t_exp", "Unsaved Backup Title")),
      ).toBe(false);
      expect(result.current.unsavedState).not.toBeNull();

      // Calling exportBackupJson exports the unsaved in-memory graph directly
      const exported = await act(async () => result.current.exportBackupJson());
      expect(exported).toBe(true);
      expect(exportJsonSpy).not.toHaveBeenCalled();
      expect(downloadSpy).toHaveBeenCalledTimes(1);
      expect(downloadSpy.mock.calls[0]?.[0]).toBe("casaops-backup-2026-10-15.json");
      expect(downloadSpy.mock.calls[0]?.[1]).toContain("Unsaved Backup Title");
      expect(result.current.refinement?.summary).toBe("Backup downloaded");
    });

    it("blocks all destructive write operations when bootStatus is recovery_unsupported", async () => {
      const inner = createCasaOpsMemoryStorage({
        clock: () => FIXED_NOW,
        localDateClock: () => FIXED_TODAY,
      });
      const saveSpy = vi.fn<typeof inner.save>((snapshot, options) =>
        inner.save(snapshot, options),
      );
      const clearSpy = vi.fn<typeof inner.clear>((options) => inner.clear(options));
      const commitImportSpy = vi.fn<typeof inner.commitImport>((raw, options) =>
        inner.commitImport(raw, options),
      );
      const restoreSpy = vi.fn<typeof inner.restorePreImportBackup>((options) =>
        inner.restorePreImportBackup(options),
      );

      const { adapter } = createSubscribableAdapterWrapper(inner, {
        persistence_mode: "persistent",
        load: async () =>
          err({
            code: "UNSUPPORTED_SCHEMA_VERSION",
            message: "Newer schema version",
            found_version: 99,
            supported_version: 1,
          }),
        save: saveSpy,
        clear: clearSpy,
        commitImport: commitImportSpy,
        restorePreImportBackup: restoreSpy,
      });

      const { result } = renderHook(() => useCasaOpsApp(), {
        wrapper: createWrapper({
          storage: adapter,
          clock: () => FIXED_NOW,
          localDateClock: () => FIXED_TODAY,
        }),
      });

      await waitFor(() => expect(result.current.bootStatus).toBe("recovery_unsupported"));

      // All 5 destructive write operations are blocked with zero adapter mutations
      expect(await act(async () => result.current.confirmClearLocalData())).toBe(false);
      expect(await act(async () => result.current.loadSampleHousehold())).toBe(false);
      expect(await act(async () => result.current.confirmRestorePreImportBackup())).toBe(false);
      expect(await act(async () => result.current.requestRestorePreImportBackup())).toBe(false);
      const created = await act(async () =>
        result.current.createSpaceEntity({
          title: "Blocked Write",
        }),
      );
      expect(created.ok).toBe(false);

      const incomingJson = JSON.stringify(createSnapshotEnvelope(createEmptyGraph(), FIXED_NOW));
      const imported = await act(async () =>
        result.current.commitImportJson(incomingJson, {
          expectedRevision: 0,
          exportCurrentFirst: false,
        }),
      );
      expect(imported.ok).toBe(false);
      if (!imported.ok) {
        expect(imported.error.code).toBe("UNSUPPORTED_SCHEMA_VERSION");
      }

      expect(saveSpy).not.toHaveBeenCalled();
      expect(clearSpy).not.toHaveBeenCalled();
      expect(commitImportSpy).not.toHaveBeenCalled();
      expect(restoreSpy).not.toHaveBeenCalled();
    });

    it("recomputes backup freshness when today rolls over in a long-lived session", async () => {
      let currentDay: IsoDate = "2026-10-15";
      let currentNow: IsoTimestamp = "2026-10-15T12:00:00.000Z";
      const inner = createCasaOpsMemoryStorage({
        clock: () => currentNow,
        localDateClock: () => currentDay,
      });
      const initialGraph = unwrap(
        createTask(
          createEmptyGraph(),
          { id: "t_fresh", title: "Freshness Task" },
          { now: currentNow },
        ),
      ).graph;
      await seedStorage(inner, initialGraph, currentNow);

      const { adapter } = createSubscribableAdapterWrapper(inner, {
        persistence_mode: "persistent",
      });

      const { result } = renderHook(() => useCasaOpsApp(), {
        wrapper: createWrapper({
          storage: adapter,
          clock: () => currentNow,
          localDateClock: () => currentDay,
        }),
      });

      await waitFor(() => expect(result.current.bootStatus).toBe("ready"));
      expect(result.current.freshness.days_since_baseline).toBe(0);
      expect(result.current.freshness.should_nudge).toBe(false);

      // Advance clock and local calendar date by 10 days without mutating meta
      currentDay = "2026-10-25";
      currentNow = "2026-10-25T12:00:00.000Z";
      act(() => {
        window.dispatchEvent(new Event("focus"));
      });

      await waitFor(() => expect(result.current.today).toBe("2026-10-25"));
      expect(result.current.freshness.days_since_baseline).toBeGreaterThanOrEqual(10);
      expect(result.current.freshness.should_nudge).toBe(true);
    });
  });

  describe("Issue #11 S0: Explore session, modals, entity/edge/spec CRUD, AC-6, AC-9, AC-11, AC-12", () => {
    it("AC-6: emits reject_other_candidates only on first vendor selection and re-anchors Undo to post-selection graph", async () => {
      const storage = createCasaOpsMemoryStorage({
        clock: () => FIXED_NOW,
        localDateClock: () => FIXED_TODAY,
      });
      let g = createEmptyGraph();
      g = unwrap(
        createBundle(
          g,
          { id: "bn_glass", title: "Glazing Combo", kind: "vendor_quote" },
          { now: FIXED_NOW },
        ),
      ).graph;
      g = unwrap(createContact(g, { id: "c_1", name: "Acme Glass" }, { now: FIXED_NOW })).graph;
      g = unwrap(createContact(g, { id: "c_2", name: "Beacon Glass" }, { now: FIXED_NOW })).graph;
      g = unwrap(createContact(g, { id: "c_3", name: "Crest Glass" }, { now: FIXED_NOW })).graph;
      g = unwrap(addHasContact(g, "bn_glass", "c_1", "candidate")).graph;
      g = unwrap(addHasContact(g, "bn_glass", "c_2", "candidate")).graph;
      g = unwrap(addHasContact(g, "bn_glass", "c_3", null)).graph;
      await seedStorage(storage, g);

      const saveSpy = vi.spyOn(storage, "save");

      const { result } = renderHook(() => useCasaOpsApp(), {
        wrapper: createWrapper({
          storage,
          clock: () => FIXED_NOW,
          localDateClock: () => FIXED_TODAY,
        }),
      });
      await waitFor(() => expect(result.current.bootStatus).toBe("volatile_ready"));
      saveSpy.mockClear();

      // First selection (0 selected before, 2 other candidates with candidate/null) -> emits promotion
      const selected = await act(async () =>
        result.current.updateBundleVendorRole("bn_glass", "c_1", "selected"),
      );
      expect(selected).toBe(true);
      expect(result.current.refinement?.summary).toBe("Marked Acme Glass as Selected");
      expect(result.current.refinement?.promotions).toEqual([
        {
          label: "Mark other 2 candidate(s) as Rejected",
          kind: "reject_other_candidates",
          bundleId: "bn_glass",
          candidateContactIds: ["c_2", "c_3"],
        },
      ]);

      // Clicking batch reject saves atomically in ONE storage.save() and re-anchors Undo to post-selection
      saveSpy.mockClear();
      const rejected = await act(async () =>
        result.current.rejectOtherBundleCandidates("bn_glass", ["c_2", "c_3"]),
      );
      expect(rejected).toBe(true);
      expect(saveSpy).toHaveBeenCalledTimes(1);
      expect(result.current.graph.edges.has_contact.find((e) => e.contact_id === "c_1")?.role).toBe(
        "selected",
      );
      expect(result.current.graph.edges.has_contact.find((e) => e.contact_id === "c_2")?.role).toBe(
        "rejected",
      );
      expect(result.current.graph.edges.has_contact.find((e) => e.contact_id === "c_3")?.role).toBe(
        "rejected",
      );

      // Undo reverts ONLY the batch rejection while preserving c_1 as selected!
      const undone = await act(async () => result.current.undoLastAction());
      expect(undone).toBe(true);
      expect(result.current.graph.edges.has_contact.find((e) => e.contact_id === "c_1")?.role).toBe(
        "selected",
      );
      expect(result.current.graph.edges.has_contact.find((e) => e.contact_id === "c_2")?.role).toBe(
        "candidate",
      );
      expect(
        result.current.graph.edges.has_contact.find((e) => e.contact_id === "c_3")?.role,
      ).toBeNull();

      // Selecting a second vendor when c_1 is already selected does NOT emit reject_other_candidates
      const secondSelected = await act(async () =>
        result.current.updateBundleVendorRole("bn_glass", "c_2", "selected"),
      );
      expect(secondSelected).toBe(true);
      expect(result.current.refinement?.promotions).toEqual([]);
    });

    it("AC-9: updateGateFields never overrides ball_in_court when setting unlock_date, and supports all field/parent/edge/spec/bulk-wire mutations", async () => {
      const storage = createCasaOpsMemoryStorage({
        clock: () => FIXED_NOW,
        localDateClock: () => FIXED_TODAY,
      });
      let g = createEmptyGraph();
      g = unwrap(createSpace(g, { id: "sp_root", title: "House" }, { now: FIXED_NOW })).graph;
      g = unwrap(createSpace(g, { id: "sp_room", title: "Kitchen" }, { now: FIXED_NOW })).graph;
      g = unwrap(
        createGate(
          g,
          { id: "gt_permit", title: "City Permit", ball_in_court: "external", unlock_date: null },
          { now: FIXED_NOW },
        ),
      ).graph;
      g = unwrap(
        createDeliverable(g, { id: "dl_cabinets", title: "Install Cabinets" }, { now: FIXED_NOW }),
      ).graph;
      g = unwrap(
        createTask(
          g,
          { id: "tk_mount", title: "Mount Uppers", execution_type: "vendor" },
          { now: FIXED_NOW },
        ),
      ).graph;
      g = unwrap(
        createTask(g, { id: "tk_push", title: "Follow up permit" }, { now: FIXED_NOW }),
      ).graph;
      g = unwrap(
        createBundle(
          g,
          { id: "bn_kitchen", title: "Kitchen Millwork", kind: "work_window" },
          { now: FIXED_NOW },
        ),
      ).graph;
      g = unwrap(
        createContact(g, { id: "ct_vendor", name: "Dana Craft" }, { now: FIXED_NOW }),
      ).graph;
      g = unwrap(addInBundle(g, "dl_cabinets", "bn_kitchen")).graph;
      await seedStorage(storage, g);

      const copyTextSpy = vi.fn(async () => true);
      const onExpandDiscoverySpy = vi.fn();

      const { result } = renderHook(() => useCasaOpsApp(), {
        wrapper: createWrapper({
          storage,
          clock: () => FIXED_NOW,
          localDateClock: () => FIXED_TODAY,
          copyText: copyTextSpy,
          onExpandDiscovery: onExpandDiscoverySpy,
        }),
      });
      await waitFor(() => expect(result.current.bootStatus).toBe("volatile_ready"));

      // Changing unlock_date from null -> ISO date does NOT override ball_in_court ("external")
      expect(
        await act(async () =>
          result.current.updateGateFields("gt_permit", {
            unlock_date: "2026-12-01",
            description: "Waiting on inspector sign-off",
          }),
        ),
      ).toBe(true);
      expect(result.current.graph.gates.gt_permit?.unlock_date).toBe("2026-12-01");
      expect(result.current.graph.gates.gt_permit?.ball_in_court).toBe("external");

      // Other field updates & setEntityBallInCourt & setEntityParent
      expect(
        await act(async () =>
          result.current.updateSpaceFields("sp_room", { description: "North wing" }),
        ),
      ).toBe(true);
      expect(
        await act(async () =>
          result.current.updateDeliverableFields("dl_cabinets", { priority: "P0" }),
        ),
      ).toBe(true);
      expect(
        await act(async () =>
          result.current.updateTaskFields("tk_mount", { execution_type: "diy", priority: "P1" }),
        ),
      ).toBe(true);
      expect(
        await act(async () =>
          result.current.updateBundleFields("bn_kitchen", {
            kind: "purchase_batch",
            notes: "Deliver Friday",
          }),
        ),
      ).toBe(true);
      expect(
        await act(async () =>
          result.current.updateContactFields("ct_vendor", { role_or_trade: "Cabinetmaker" }),
        ),
      ).toBe(true);
      expect(await act(async () => result.current.setEntityBallInCourt("gt_permit", "none"))).toBe(
        true,
      );
      expect(result.current.graph.gates.gt_permit?.ball_in_court).toBe("none");

      expect(await act(async () => result.current.setEntityParent("sp_room", "sp_root"))).toBe(
        true,
      );
      expect(result.current.graph.spaces.sp_room?.parent_id).toBe("sp_root");

      // Edge CRUD: dependency, fulfills, advances, in_space, in_bundle, contact with role
      expect(await act(async () => result.current.addDependencyEdge("tk_mount", "gt_permit"))).toBe(
        true,
      );
      expect(
        await act(async () => result.current.removeDependencyEdge("tk_mount", "gt_permit")),
      ).toBe(true);
      expect(await act(async () => result.current.addFulfillsEdge("tk_mount", "dl_cabinets"))).toBe(
        true,
      );
      expect(
        await act(async () => result.current.removeFulfillsEdge("tk_mount", "dl_cabinets")),
      ).toBe(true);
      expect(await act(async () => result.current.addAdvancesEdge("tk_push", "gt_permit"))).toBe(
        true,
      );
      expect(await act(async () => result.current.removeAdvancesEdge("tk_push", "gt_permit"))).toBe(
        true,
      );
      expect(await act(async () => result.current.addInSpaceEdge("tk_mount", "sp_room"))).toBe(
        true,
      );
      expect(await act(async () => result.current.removeInSpaceEdge("tk_mount", "sp_room"))).toBe(
        true,
      );
      expect(await act(async () => result.current.addInBundleEdge("tk_mount", "bn_kitchen"))).toBe(
        true,
      );
      expect(
        await act(async () => result.current.removeInBundleEdge("tk_mount", "bn_kitchen")),
      ).toBe(true);
      expect(
        await act(async () =>
          result.current.linkContactToEntity("bn_kitchen", "ct_vendor", "candidate"),
        ),
      ).toBe(true);
      expect(
        result.current.graph.edges.has_contact.find(
          (e) => e.entity_id === "bn_kitchen" && e.contact_id === "ct_vendor",
        )?.role,
      ).toBe("candidate");

      // Space reference spec CRUD
      expect(
        await act(async () =>
          result.current.addSpaceSpec("sp_room", {
            kind: "note",
            label: "Wall width",
            value: "320 cm",
          }),
        ),
      ).toBe(true);
      const specId = result.current.graph.reference_specs[0]?.id;
      expect(specId).toBeDefined();
      if (specId !== undefined) {
        expect(
          await act(async () => result.current.updateSpaceSpec(specId, { value: "325 cm" })),
        ).toBe(true);
        expect(result.current.graph.reference_specs[0]?.value).toBe("325 cm");
        expect(await act(async () => result.current.removeSpaceSpec(specId))).toBe(true);
        expect(result.current.graph.reference_specs).toHaveLength(0);
      }

      // Bulk-wire gate to bundle
      const bulkRes = await act(async () =>
        result.current.commitBulkWireGateToBundle("gt_permit", "bn_kitchen", ["dl_cabinets"]),
      );
      expect(bulkRes.ok).toBe(true);
      if (bulkRes.ok) {
        expect(bulkRes.output.wired_ids).toEqual(["dl_cabinets"]);
      }

      // Runtime capabilities + modal toggles
      expect(await result.current.copyText("hello")).toBe(true);
      expect(copyTextSpy).toHaveBeenCalledWith("hello");
      result.current.onExpandDiscovery?.("tk_mount");
      expect(onExpandDiscoverySpy).toHaveBeenCalledWith("tk_mount");

      act(() => {
        result.current.openBulkWireModal({ bundleId: "bn_kitchen" });
        result.current.openDeleteEntityModal("tk_mount");
        result.current.openCreateModal({ kind: "bundle" });
        result.current.openSpecsPreview({ entityType: "task", entityId: "tk_mount" });
      });
      expect(result.current.bulkWireModal).toEqual({ bundleId: "bn_kitchen" });
      expect(result.current.deleteEntityModalId).toBe("tk_mount");
      expect(result.current.createModal).toEqual({ kind: "bundle" });
      expect(result.current.specsPreviewTarget).toEqual({
        entityType: "task",
        entityId: "tk_mount",
      });

      act(() => {
        result.current.closeBulkWireModal();
        result.current.closeDeleteEntityModal();
        result.current.closeCreateModal();
        result.current.closeSpecsPreview();
      });
      expect(result.current.bulkWireModal).toBeNull();
      expect(result.current.deleteEntityModalId).toBeNull();
      expect(result.current.createModal).toBeNull();
      expect(result.current.specsPreviewTarget).toBeNull();
    });

    it("AC-11: creates Space, Bundle, atomic auto-linked Contact, and extended fallback entities (parentGateId, advancesGateId, contactId, dependsOnDeliverableId)", async () => {
      const storage = createCasaOpsMemoryStorage({
        clock: () => FIXED_NOW,
        localDateClock: () => FIXED_TODAY,
      });
      let g = createEmptyGraph();
      g = unwrap(
        createGate(g, { id: "gt_parent", title: "Parent Gate" }, { now: FIXED_NOW }),
      ).graph;
      g = unwrap(
        createDeliverable(g, { id: "dl_counter", title: "Countertop" }, { now: FIXED_NOW }),
      ).graph;
      await seedStorage(storage, g);

      const saveSpy = vi.spyOn(storage, "save");

      const { result } = renderHook(() => useCasaOpsApp(), {
        wrapper: createWrapper({
          storage,
          clock: () => FIXED_NOW,
          localDateClock: () => FIXED_TODAY,
        }),
      });
      await waitFor(() => expect(result.current.bootStatus).toBe("volatile_ready"));

      // createSpaceEntity + nested sub-space
      const rootSpace = await act(async () =>
        result.current.createSpaceEntity({ title: "Main Floor", description: "Ground level" }),
      );
      expect(rootSpace.ok).toBe(true);
      const rootSpaceId = rootSpace.ok ? rootSpace.entityId : "";

      const subSpace = await act(async () =>
        result.current.createSpaceEntity({ title: "Pantry", parentId: rootSpaceId }),
      );
      expect(subSpace.ok).toBe(true);
      if (subSpace.ok) {
        expect(result.current.graph.spaces[subSpace.entityId]?.parent_id).toBe(rootSpaceId);
      }

      // createBundleEntity
      const bundleRes = await act(async () =>
        result.current.createBundleEntity({
          title: "Stone Quotes",
          kind: "vendor_quote",
          notes: "Compare 3 bids",
        }),
      );
      expect(bundleRes.ok).toBe(true);
      const bundleId = bundleRes.ok ? bundleRes.entityId : "";

      // createContactEntity with atomic autoLink on Bundle (defaults role = "candidate") in ONE save()
      saveSpy.mockClear();
      const contactRes = await act(async () =>
        result.current.createContactEntity({
          name: "Metro Stone",
          roleOrTrade: "Fabricator",
          phone: "+15550199",
          autoLink: { entityId: bundleId },
        }),
      );
      expect(contactRes.ok).toBe(true);
      expect(saveSpy).toHaveBeenCalledTimes(1);
      const contactId = contactRes.ok ? contactRes.entityId : "";
      expect(
        result.current.graph.edges.has_contact.some(
          (e) => e.entity_id === bundleId && e.contact_id === contactId && e.role === "candidate",
        ),
      ).toBe(true);
    });

    it("AC-12: deleteEntityWithPolicy prunes deleted_ids from drawer, focusSession, and exploreSession, and reopens entity on Undo if deletion closed the drawer", async () => {
      const storage = createCasaOpsMemoryStorage({
        clock: () => FIXED_NOW,
        localDateClock: () => FIXED_TODAY,
      });
      let g = createEmptyGraph();
      g = unwrap(createSpace(g, { id: "sp_main", title: "Main Floor" }, { now: FIXED_NOW })).graph;
      g = unwrap(
        createSpace(g, { id: "sp_sub", title: "Closet", parent_id: "sp_main" }, { now: FIXED_NOW }),
      ).graph;
      g = unwrap(createSpace(g, { id: "sp_other", title: "Garage" }, { now: FIXED_NOW })).graph;
      await seedStorage(storage, g);

      const { result } = renderHook(() => useCasaOpsApp(), {
        wrapper: createWrapper({
          storage,
          clock: () => FIXED_NOW,
          localDateClock: () => FIXED_TODAY,
        }),
      });
      await waitFor(() => expect(result.current.bootStatus).toBe("volatile_ready"));

      // Populate focusSession, exploreSession, and open drawer on sp_main -> sp_sub
      act(() => {
        result.current.updateFocusSession((prev) => ({
          ...prev,
          doNow: { ...prev.doNow, spaceIds: ["sp_main", "sp_other"] },
        }));
        result.current.updateExploreSession((prev) => ({
          ...prev,
          collapsedSpaceIds: ["sp_main", "sp_other"],
          deliverables: { ...prev.deliverables, spaceIds: ["sp_sub", "sp_other"] },
        }));
        result.current.inspectEntity("sp_main");
        result.current.pushInspectEntity("sp_sub");
      });

      expect(result.current.drawerStack).toEqual(["sp_main", "sp_sub"]);
      expect(
        JSON.parse(window.sessionStorage.getItem(EXPLORE_SESSION_STORAGE_KEY) ?? "{}"),
      ).toMatchObject({
        collapsedSpaceIds: ["sp_main", "sp_other"],
      });

      // Cascade delete sp_main -> removes both sp_main and sp_sub, closing the drawer completely
      const delRes = await act(async () =>
        result.current.deleteEntityWithPolicy("sp_main", "cascade"),
      );
      expect(delRes.ok).toBe(true);
      if (delRes.ok) {
        expect(delRes.deletedIds).toEqual(expect.arrayContaining(["sp_main", "sp_sub"]));
      }
      expect(result.current.graph.spaces.sp_main).toBeUndefined();
      expect(result.current.graph.spaces.sp_sub).toBeUndefined();
      expect(result.current.drawerStack).toEqual([]);
      expect(result.current.route.inspectId).toBeNull();
      expect(result.current.focusSession.doNow.spaceIds).toEqual(["sp_other"]);
      expect(result.current.exploreSession.collapsedSpaceIds).toEqual(["sp_other"]);
      expect(result.current.exploreSession.deliverables.spaceIds).toEqual(["sp_other"]);
      expect(result.current.refinement?.summary).toBe("Deleted Main Floor and 1 nested item");

      // Post-delete Undo restores previousGraph AND reopens sp_main in the drawer!
      const undone = await act(async () => result.current.undoLastAction());
      expect(undone).toBe(true);
      expect(result.current.graph.spaces.sp_main?.title).toBe("Main Floor");
      expect(result.current.graph.spaces.sp_sub?.title).toBe("Closet");
      expect(result.current.route.inspectId).toBe("sp_main");
      expect(result.current.drawerStack).toEqual(["sp_main"]);

      // Now inspect [sp_other, sp_sub] and delete sp_sub -> drawer stays open on sp_other
      act(() => {
        result.current.inspectEntity("sp_other");
        result.current.pushInspectEntity("sp_sub");
      });
      const delSubRes = await act(async () =>
        result.current.deleteEntityWithPolicy("sp_sub", "reject"),
      );
      expect(delSubRes.ok).toBe(true);
      expect(result.current.route.inspectId).toBe("sp_other");
      expect(result.current.drawerStack).toEqual(["sp_other"]);

      // Undo restores sp_sub without clobbering the open drawer on sp_other
      await act(async () => result.current.undoLastAction());
      expect(result.current.graph.spaces.sp_sub).toBeDefined();
      expect(result.current.route.inspectId).toBe("sp_other");
    });
  });

  describe("Issue #12 S0: Graph routing contracts, isDrawerDirty, external sync & local deletion tracking", () => {
    it("AC-1 & AC-7: exposes graph routing helpers, preserves dependencies.onViewInGraph, and tracks isDrawerDirty", async () => {
      const storage = createCasaOpsMemoryStorage({
        clock: () => FIXED_NOW,
        localDateClock: () => FIXED_TODAY,
      });
      let g = createEmptyGraph();
      g = unwrap(createTask(g, { id: "task_a", title: "Task A" }, { now: FIXED_NOW })).graph;
      g = unwrap(createTask(g, { id: "task_b", title: "Task B" }, { now: FIXED_NOW })).graph;
      await seedStorage(storage, g);

      const onViewInGraphSpy = vi.fn();

      const { result } = renderHook(() => useCasaOpsApp(), {
        wrapper: createWrapper({
          storage,
          clock: () => FIXED_NOW,
          localDateClock: () => FIXED_TODAY,
          onViewInGraph: onViewInGraphSpy,
        }),
      });
      await waitFor(() => expect(result.current.bootStatus).toBe("volatile_ready"));

      // AC-7: isDrawerDirty defaults to false and updates via setDrawerDirty
      expect(result.current.isDrawerDirty).toBe(false);
      act(() => {
        result.current.setDrawerDirty(true);
      });
      expect(result.current.isDrawerDirty).toBe(true);
      act(() => {
        result.current.setDrawerDirty(false);
      });
      expect(result.current.isDrawerDirty).toBe(false);

      // dependencies.onViewInGraph preserved unchanged during S0
      result.current.onViewInGraph?.("task_a");
      expect(onViewInGraphSpy).toHaveBeenCalledWith("task_a");

      // AC-1: graph navigation & stack contracts wired through provider
      act(() => {
        result.current.navigateToGraph({ focusId: "task_a", mode: "canvas" });
      });
      expect(result.current.route.pillar).toBe("graph");
      expect(result.current.route.graphFocusId).toBe("task_a");
      expect(result.current.route.graphMode).toBe("canvas");
      expect(result.current.graphFocusStack).toEqual(["task_a"]);

      act(() => {
        result.current.pushGraphFocus("task_b");
      });
      expect(result.current.route.graphFocusId).toBe("task_b");
      expect(result.current.graphFocusStack).toEqual(["task_a", "task_b"]);

      act(() => {
        result.current.setGraphMode("lineage", { replace: true });
      });
      expect(result.current.route.graphMode).toBe("lineage");

      let pruned: { readonly removedFocusId: string | null; readonly nextFocusId: string | null } =
        {
          removedFocusId: null,
          nextFocusId: null,
        };
      act(() => {
        pruned = result.current.pruneGraphFocusIds((id) => id === "task_a");
      });
      expect(pruned).toEqual({ removedFocusId: "task_b", nextFocusId: "task_a" });
      expect(result.current.route.graphFocusId).toBe("task_a");
      expect(result.current.graphFocusStack).toEqual(["task_a"]);

      act(() => {
        result.current.setGraphFocus(null, { replace: true, clearStack: true });
      });
      expect(result.current.route.graphFocusId).toBeNull();
      expect(result.current.graphFocusStack).toEqual([]);
    });

    it("AC-10: increments lastExternalSyncSeq on external sync, commitImportJson, and confirmRestorePreImportBackup, and tracks/clears lastLocalDeletedIds", async () => {
      const inner = createCasaOpsMemoryStorage({
        clock: () => FIXED_NOW,
        localDateClock: () => FIXED_TODAY,
      });
      let g = createEmptyGraph();
      g = unwrap(createSpace(g, { id: "sp_keep", title: "Kitchen" }, { now: FIXED_NOW })).graph;
      g = unwrap(createSpace(g, { id: "sp_del", title: "Pantry" }, { now: FIXED_NOW })).graph;
      g = unwrap(
        createSpace(g, { id: "sp_sub", title: "Shelf", parent_id: "sp_del" }, { now: FIXED_NOW }),
      ).graph;
      await seedStorage(inner, g);

      const { adapter, emit } = createSubscribableAdapterWrapper(inner);

      const { result } = renderHook(() => useCasaOpsApp(), {
        wrapper: createWrapper({
          storage: adapter,
          clock: () => FIXED_NOW,
          localDateClock: () => FIXED_TODAY,
        }),
      });
      await waitFor(() => expect(result.current.bootStatus).toBe("volatile_ready"));

      expect(result.current.lastExternalSyncSeq).toBe(0);
      expect(result.current.lastLocalDeletedIds).toEqual([]);

      // Local deleteEntityWithPolicy records deletedIds in lastLocalDeletedIds
      const deleted = await act(async () =>
        result.current.deleteEntityWithPolicy("sp_del", "cascade"),
      );
      expect(deleted.ok).toBe(true);
      expect(result.current.lastLocalDeletedIds).toEqual(
        expect.arrayContaining(["sp_del", "sp_sub"]),
      );
      expect(result.current.lastExternalSyncSeq).toBe(0);

      // External multi-tab sync increments lastExternalSyncSeq and clears lastLocalDeletedIds
      const remoteGraph = unwrap(
        createSpace(
          createEmptyGraph(),
          { id: "sp_keep", title: "Kitchen Remote" },
          { now: FIXED_NOW },
        ),
      ).graph;
      const remoteRev = await seedStorage(inner, remoteGraph);
      act(() => {
        emit({
          type: "SNAPSHOT_UPDATED",
          source_tab_id: "other-tab",
          revision: remoteRev,
          cause: "save",
        });
      });
      await waitFor(() => expect(result.current.lastExternalSyncSeq).toBe(1));
      expect(result.current.lastLocalDeletedIds).toEqual([]);

      // commitImportJson increments lastExternalSyncSeq and clears lastLocalDeletedIds
      const importGraph = unwrap(
        createTask(
          createEmptyGraph(),
          { id: "task_imp", title: "Imported Task" },
          { now: FIXED_NOW },
        ),
      ).graph;
      const importJson = JSON.stringify(createSnapshotEnvelope(importGraph, FIXED_NOW));
      const importRes = await act(async () =>
        result.current.commitImportJson(importJson, {
          expectedRevision: result.current.revision,
          exportCurrentFirst: false,
        }),
      );
      expect(importRes).toEqual({ ok: true, preImportBackupSaved: true });
      expect(result.current.lastExternalSyncSeq).toBe(2);
      expect(result.current.lastLocalDeletedIds).toEqual([]);

      // confirmRestorePreImportBackup increments lastExternalSyncSeq and clears lastLocalDeletedIds
      const restored = await act(async () => result.current.confirmRestorePreImportBackup());
      expect(restored).toBe(true);
      expect(result.current.lastExternalSyncSeq).toBe(3);
      expect(result.current.lastLocalDeletedIds).toEqual([]);
    });
  });

  describe("Issue #13 S0B: Layer 4 discovery/capture contracts, operational parity, dual note Undo & atomic commits", () => {
    it("exposes clock, idGenerator, Layer 4 discovery state, hasLayer4ModalOpen, and defaults onExpandDiscovery to openDiscoveryExpansion", async () => {
      const storage = createCasaOpsMemoryStorage({
        clock: () => FIXED_NOW,
        localDateClock: () => FIXED_TODAY,
      });
      let seq = 0;
      const customIdGen = () => `id_${++seq}`;

      const { result, unmount } = renderHook(() => useCasaOpsApp(), {
        wrapper: createWrapper({
          storage,
          clock: () => FIXED_NOW,
          localDateClock: () => FIXED_TODAY,
          idGenerator: customIdGen,
        }),
      });
      await waitFor(() => expect(result.current.bootStatus).toBe("volatile_empty"));

      expect(result.current.clock()).toBe(FIXED_NOW);
      expect(result.current.idGenerator()).toBe("id_1");
      expect(result.current.discoveryExpansionTaskId).toBeNull();
      expect(result.current.hasLayer4ModalOpen).toBe(false);

      // Default onExpandDiscovery opens DiscoveryExpansionDrawer state and sets hasLayer4ModalOpen
      act(() => {
        result.current.onExpandDiscovery?.("task_disc_1");
      });
      expect(result.current.discoveryExpansionTaskId).toBe("task_disc_1");
      expect(result.current.hasLayer4ModalOpen).toBe(true);

      act(() => {
        result.current.closeDiscoveryExpansion();
      });
      expect(result.current.discoveryExpansionTaskId).toBeNull();
      expect(result.current.hasLayer4ModalOpen).toBe(false);

      // Opening Quick Capture also sets hasLayer4ModalOpen
      act(() => {
        result.current.openCapture({ initialEntityType: "task", sourceView: "focus_do_now" });
      });
      expect(result.current.hasLayer4ModalOpen).toBe(true);
      act(() => {
        result.current.closeCapture();
      });
      expect(result.current.hasLayer4ModalOpen).toBe(false);
      unmount();

      // Custom dependencies.onExpandDiscovery override is preserved
      const customExpandSpy = vi.fn();
      const { result: overrideResult } = renderHook(() => useCasaOpsApp(), {
        wrapper: createWrapper({
          storage,
          clock: () => FIXED_NOW,
          localDateClock: () => FIXED_TODAY,
          onExpandDiscovery: customExpandSpy,
        }),
      });
      await waitFor(() => expect(overrideResult.current.bootStatus).toBe("volatile_empty"));

      act(() => {
        overrideResult.current.onExpandDiscovery?.("task_disc_override");
      });
      expect(customExpandSpy).toHaveBeenCalledWith("task_disc_override");
      expect(overrideResult.current.discoveryExpansionTaskId).toBeNull();
    });

    it("AC-6: supports setTaskOrDeliverableInProgress for Tasks (even when blocked) and Deliverables with Undo", async () => {
      const storage = createCasaOpsMemoryStorage({
        clock: () => FIXED_NOW,
        localDateClock: () => FIXED_TODAY,
      });
      let g = createEmptyGraph();
      g = unwrap(
        createGate(
          g,
          { id: "gate_lock", title: "Permit Approval", ball_in_court: "external" },
          { now: FIXED_NOW },
        ),
      ).graph;
      g = unwrap(
        createTask(g, { id: "task_blocked", title: "Order Fixtures" }, { now: FIXED_NOW }),
      ).graph;
      g = unwrap(addDependency(g, "task_blocked", "gate_lock")).graph;
      g = unwrap(
        createDeliverable(g, { id: "deliv_bath", title: "Shower Enclosure" }, { now: FIXED_NOW }),
      ).graph;
      await seedStorage(storage, g);

      const { result } = renderHook(() => useCasaOpsApp(), {
        wrapper: createWrapper({
          storage,
          clock: () => FIXED_NOW,
          localDateClock: () => FIXED_TODAY,
        }),
      });
      await waitFor(() => expect(result.current.bootStatus).toBe("volatile_ready"));
      expect(result.current.derived.tasks.task_blocked?.is_blocked).toBe(true);

      // Start blocked task -> allowed
      const startedTask = await act(async () =>
        result.current.setTaskOrDeliverableInProgress("task_blocked", true),
      );
      expect(startedTask).toBe(true);
      expect(result.current.graph.tasks.task_blocked?.status).toBe("in_progress");
      expect(result.current.refinement?.summary).toBe('Started "Order Fixtures"');

      // Back to To Do
      const backTask = await act(async () =>
        result.current.setTaskOrDeliverableInProgress("task_blocked", false),
      );
      expect(backTask).toBe(true);
      expect(result.current.graph.tasks.task_blocked?.status).toBe("todo");
      expect(result.current.refinement?.summary).toBe('Moved "Order Fixtures" back to To Do');

      // Deliverable: Start -> Back to Planned -> Undo
      const startedDeliv = await act(async () =>
        result.current.setTaskOrDeliverableInProgress("deliv_bath", true),
      );
      expect(startedDeliv).toBe(true);
      expect(result.current.graph.deliverables.deliv_bath?.status).toBe("in_progress");
      expect(result.current.refinement?.summary).toBe('Started "Shower Enclosure"');

      const backDeliv = await act(async () =>
        result.current.setTaskOrDeliverableInProgress("deliv_bath", false),
      );
      expect(backDeliv).toBe(true);
      expect(result.current.graph.deliverables.deliv_bath?.status).toBe("planned");
      expect(result.current.refinement?.summary).toBe('Moved "Shower Enclosure" back to Planned');

      await act(async () => result.current.undoLastAction());
      expect(result.current.graph.deliverables.deliv_bath?.status).toBe("in_progress");
    });

    it("AC-6: preserves follow_up_date on Gate me<->none transitions and Take Turn, clears & announces on external->me/none only when date existed", async () => {
      const storage = createCasaOpsMemoryStorage({
        clock: () => FIXED_NOW,
        localDateClock: () => FIXED_TODAY,
      });
      let g = createEmptyGraph();
      g = unwrap(
        createGate(
          g,
          {
            id: "gate_a",
            title: "Electrical Inspection",
            ball_in_court: "me",
            follow_up_date: "2026-10-20",
          },
          { now: FIXED_NOW },
        ),
      ).graph;
      g = unwrap(
        createGate(
          g,
          {
            id: "gate_no_date",
            title: "HOA Sign-Off",
            ball_in_court: "external",
            follow_up_date: null,
          },
          { now: FIXED_NOW },
        ),
      ).graph;
      await seedStorage(storage, g);

      const { result } = renderHook(() => useCasaOpsApp(), {
        wrapper: createWrapper({
          storage,
          clock: () => FIXED_NOW,
          localDateClock: () => FIXED_TODAY,
        }),
      });
      await waitFor(() => expect(result.current.bootStatus).toBe("volatile_ready"));

      // Gate me -> none preserves follow_up_date and does NOT say "(check-in cleared)"
      const toNone = await act(async () => result.current.setEntityBallInCourt("gate_a", "none"));
      expect(toNone).toBe(true);
      expect(result.current.graph.gates.gate_a?.ball_in_court).toBe("none");
      expect(result.current.graph.gates.gate_a?.follow_up_date).toBe("2026-10-20");
      expect(result.current.refinement?.summary).not.toContain("check-in cleared");
      expect(result.current.refinement?.noteActionLabel).toBe('+ Note on "Electrical Inspection"');
      expect(result.current.refinement?.flipUndoLabel).toBe("Undo Flip");

      // Gate none -> me via takeTurnEntity also preserves follow_up_date
      const takeFromNone = await act(async () => result.current.takeTurnEntity("gate_a"));
      expect(takeFromNone).toBe(true);
      expect(result.current.graph.gates.gate_a?.ball_in_court).toBe("me");
      expect(result.current.graph.gates.gate_a?.follow_up_date).toBe("2026-10-20");
      expect(result.current.refinement?.summary).not.toContain("check-in cleared");
      expect(result.current.refinement?.noteActionLabel).toBe('+ Note on "Electrical Inspection"');
      expect(result.current.refinement?.flipUndoLabel).toBe("Undo Flip");

      // Move to external (keeps follow_up_date), then external -> none auto-clears and announces "(check-in cleared)"
      await act(async () => result.current.setEntityBallInCourt("gate_a", "external"));
      expect(result.current.graph.gates.gate_a?.follow_up_date).toBe("2026-10-20");

      await act(async () => result.current.setEntityBallInCourt("gate_a", "none"));
      expect(result.current.graph.gates.gate_a?.ball_in_court).toBe("none");
      expect(result.current.graph.gates.gate_a?.follow_up_date).toBeNull();
      expect(result.current.refinement?.summary).toContain("(check-in cleared)");

      // external -> me when prevFollowUpDate === null does NOT append "(check-in cleared)"
      await act(async () => result.current.setEntityBallInCourt("gate_no_date", "me"));
      expect(result.current.graph.gates.gate_no_date?.ball_in_court).toBe("me");
      expect(result.current.refinement?.summary).not.toContain("(check-in cleared)");
      expect(result.current.refinement?.noteActionLabel).toBe('+ Note on "HOA Sign-Off"');
      expect(result.current.refinement?.flipUndoLabel).toBe("Undo Flip");
    });

    it("AC-6: updateGateUnlockDate offers bidirectional set_gate_turn promotions preserving follow_up_date and refinement undo chain", async () => {
      const storage = createCasaOpsMemoryStorage({
        clock: () => FIXED_NOW,
        localDateClock: () => FIXED_TODAY,
      });
      let g = createEmptyGraph();
      g = unwrap(
        createGate(
          g,
          {
            id: "gate_cal",
            title: "Cabinet Delivery Window",
            ball_in_court: "external",
            follow_up_date: "2026-10-18",
            unlock_date: null,
          },
          { now: FIXED_NOW },
        ),
      ).graph;
      await seedStorage(storage, g);

      const { result } = renderHook(() => useCasaOpsApp(), {
        wrapper: createWrapper({
          storage,
          clock: () => FIXED_NOW,
          localDateClock: () => FIXED_TODAY,
        }),
      });
      await waitFor(() => expect(result.current.bootStatus).toBe("volatile_ready"));

      // Setting future unlock_date on non-passive gate offers Switch to Passive / Date-Driven
      const setFuture = await act(async () =>
        result.current.updateGateUnlockDate("gate_cal", "2026-10-30"),
      );
      expect(setFuture).toBe(true);
      expect(result.current.graph.gates.gate_cal?.unlock_date).toBe("2026-10-30");
      expect(result.current.refinement?.promotions).toContainEqual({
        kind: "set_gate_turn",
        entityId: "gate_cal",
        gateTurn: "none",
        label: "Switch to Passive / Date-Driven",
      });

      // Applying the promotion with preserveFollowUpDate + preserveRefinementChain preserves check-in date and chains Undo
      const switchedPassive = await act(async () =>
        result.current.setEntityBallInCourt("gate_cal", "none", {
          preserveFollowUpDate: true,
          preserveRefinementChain: true,
        }),
      );
      expect(switchedPassive).toBe(true);
      expect(result.current.graph.gates.gate_cal?.ball_in_court).toBe("none");
      expect(result.current.graph.gates.gate_cal?.follow_up_date).toBe("2026-10-18");

      // Single Undo reverts BOTH turn switch and unlock date update
      await act(async () => result.current.undoLastAction());
      expect(result.current.graph.gates.gate_cal?.unlock_date).toBeNull();
      expect(result.current.graph.gates.gate_cal?.ball_in_court).toBe("external");
      expect(result.current.graph.gates.gate_cal?.follow_up_date).toBe("2026-10-18");

      // Now set unlock_date & switch to passive, then clear unlock_date -> warns Passive Watch & offers Switch to My Turn
      await act(async () => result.current.updateGateUnlockDate("gate_cal", "2026-10-30"));
      await act(async () =>
        result.current.setEntityBallInCourt("gate_cal", "none", { preserveFollowUpDate: true }),
      );

      const cleared = await act(async () => result.current.updateGateUnlockDate("gate_cal", null));
      expect(cleared).toBe(true);
      expect(result.current.graph.gates.gate_cal?.unlock_date).toBeNull();
      expect(result.current.refinement?.summary).toBe(
        "Unlock date cleared — gate is now in Passive Watch",
      );
      expect(result.current.refinement?.promotions).toContainEqual({
        kind: "set_gate_turn",
        entityId: "gate_cal",
        gateTurn: "me",
        label: "Switch to My Turn",
      });
    });

    it("AC-6 & AC-7: supports dual RefinementBar [+ Note] Undo, Timeline composer Undo restore, and clears undo slots on external sync/import", async () => {
      const inner = createCasaOpsMemoryStorage({
        clock: () => FIXED_NOW,
        localDateClock: () => FIXED_TODAY,
      });
      let g = createEmptyGraph();
      g = unwrap(
        createTask(
          g,
          { id: "task_note", title: "Confirm Tile Order", ball_in_court: "me" },
          { now: FIXED_NOW },
        ),
      ).graph;
      await seedStorage(inner, g);
      const { adapter, emit } = createSubscribableAdapterWrapper(inner);

      const { result } = renderHook(() => useCasaOpsApp(), {
        wrapper: createWrapper({
          storage: adapter,
          clock: () => FIXED_NOW,
          localDateClock: () => FIXED_TODAY,
        }),
      });
      await waitFor(() => expect(result.current.bootStatus).toBe("volatile_ready"));

      // 1. Hand off task -> add inline note via refinement_bar -> Undo Note -> Undo Flip
      await act(async () => result.current.handOffEntity("task_note"));
      expect(result.current.refinement?.noteActionLabel).toBe('+ Note on "Confirm Tile Order"');
      expect(result.current.refinement?.flipUndoLabel).toBe("Undo Flip");

      const barNoteOk = await act(async () =>
        result.current.addNoteToEntity("task_note", "Left voicemail for vendor", {
          source: "refinement_bar",
        }),
      );
      expect(barNoteOk).toBe(true);
      expect(result.current.refinement?.summary).toBe('Note added to "Confirm Tile Order"');
      expect(result.current.refinement?.canUndoNote).toBe(true);
      expect(result.current.refinement?.showNoteAction).toBe(false);
      expect(result.current.refinement?.canUndo).toBe(true);
      expect(result.current.graph.timeline.filter((e) => e.kind === "note")).toHaveLength(1);

      // Undo Note restores preNoteGraph (keeps flip!) and sets restoredRefinementNote
      const noteUndone = await act(async () => result.current.undoRefinementNote());
      expect(noteUndone).toBe(true);
      expect(result.current.graph.tasks.task_note?.ball_in_court).toBe("external");
      expect(result.current.graph.timeline.filter((e) => e.kind === "note")).toHaveLength(0);
      expect(result.current.refinement?.canUndoNote).toBe(false);
      expect(result.current.refinement?.showNoteAction).toBe(true);
      expect(result.current.refinement?.canUndo).toBe(true);
      expect(result.current.restoredRefinementNote).toEqual({
        text: "Left voicemail for vendor",
        seq: 1,
      });

      act(() => result.current.clearRestoredRefinementNote());
      expect(result.current.restoredRefinementNote).toBeNull();

      // Undo Flip (undoLastAction) still restores preTriggerGraph cleanly!
      const flipUndone = await act(async () => result.current.undoLastAction());
      expect(flipUndone).toBe(true);
      expect(result.current.graph.tasks.task_note?.ball_in_court).toBe("me");

      // 2. AC-7 Timeline composer note -> undoLastAction restores previousGraph AND sets restoredTimelineDraft
      const timelineNoteOk = await act(async () =>
        result.current.addNoteToEntity("task_note", "  Measured 42 sq ft  ", {
          source: "timeline",
        }),
      );
      expect(timelineNoteOk).toBe(true);
      expect(result.current.refinement?.summary).toBe('Note added to "Confirm Tile Order"');
      expect(result.current.graph.timeline.filter((e) => e.kind === "note")).toHaveLength(1);

      const timelineUndone = await act(async () => result.current.undoLastAction());
      expect(timelineUndone).toBe(true);
      expect(result.current.graph.timeline.filter((e) => e.kind === "note")).toHaveLength(0);
      expect(result.current.restoredTimelineDraft).toEqual({
        entityId: "task_note",
        text: "Measured 42 sq ft",
        seq: 1,
      });

      act(() => result.current.clearRestoredTimelineDraft());
      expect(result.current.restoredTimelineDraft).toBeNull();

      // 3. External SNAPSHOT_UPDATED, STORAGE_CLEARED, REVISION_CONFLICT, and JSON import all clear preTriggerGraph and preNoteGraph
      await act(async () => result.current.handOffEntity("task_note"));
      await act(async () =>
        result.current.addNoteToEntity("task_note", "Draft note before sync", {
          source: "refinement_bar",
        }),
      );
      expect(result.current.refinement?.canUndoNote).toBe(true);

      const remoteRev = await seedStorage(inner, result.current.graph);
      act(() => {
        emit({
          type: "SNAPSHOT_UPDATED",
          source_tab_id: "tab-2",
          revision: remoteRev,
          cause: "save",
        });
      });
      await waitFor(() => expect(result.current.lastExternalSyncSeq).toBe(1));
      expect(await act(async () => result.current.undoRefinementNote())).toBe(false);
      expect(await act(async () => result.current.undoLastAction())).toBe(false);

      // JSON import clears both preTriggerGraph and preNoteGraph
      await act(async () => result.current.handOffEntity("task_note"));
      await act(async () =>
        result.current.addNoteToEntity("task_note", "Note before import", {
          source: "refinement_bar",
        }),
      );
      expect(result.current.refinement?.canUndoNote).toBe(true);
      const importJson = JSON.stringify(createSnapshotEnvelope(g, FIXED_NOW));
      await act(async () =>
        result.current.commitImportJson(importJson, {
          expectedRevision: result.current.revision,
          exportCurrentFirst: false,
        }),
      );
      expect(await act(async () => result.current.undoRefinementNote())).toBe(false);
      expect(await act(async () => result.current.undoLastAction())).toBe(false);

      // REVISION_CONFLICT clears both preTriggerGraph, preNoteGraph, and canUndoNote
      await act(async () => result.current.handOffEntity("task_note"));
      await act(async () =>
        result.current.addNoteToEntity("task_note", "Note before conflict", {
          source: "refinement_bar",
        }),
      );
      expect(result.current.refinement?.canUndoNote).toBe(true);
      vi.spyOn(inner, "save").mockResolvedValueOnce(
        err({
          code: "REVISION_CONFLICT",
          message: "Stale revision",
          expected_revision: result.current.revision,
          actual_revision: result.current.revision + 1,
        }),
      );
      const conflicted = await act(async () =>
        result.current.updateEntityTitle("task_note", "Conflicted Title"),
      );
      expect(conflicted).toBe(false);
      expect(result.current.refinement?.canUndo).toBe(false);
      expect(result.current.refinement?.canUndoNote).toBe(false);
      expect(await act(async () => result.current.undoRefinementNote())).toBe(false);
      expect(await act(async () => result.current.undoLastAction())).toBe(false);

      // STORAGE_CLEARED clears both preTriggerGraph and preNoteGraph
      await act(async () => result.current.handOffEntity("task_note"));
      await act(async () =>
        result.current.addNoteToEntity("task_note", "Note before clear", {
          source: "refinement_bar",
        }),
      );
      await inner.clear();
      act(() => {
        emit({
          type: "STORAGE_CLEARED",
          source_tab_id: "tab-3",
          revision: 0,
        });
      });
      await waitFor(() => expect(result.current.isEmpty).toBe(true));
      expect(await act(async () => result.current.undoRefinementNote())).toBe(false);
      expect(await act(async () => result.current.undoLastAction())).toBe(false);
    });

    it("AC-3 & AC-10: commitAtomicGraphChange, switchDiscoveryFulfillsToPrerequisite, and unlinkDiscoveryFulfills support suppressRefinementBar, atomic Undo, and silent domain errors", async () => {
      const storage = createCasaOpsMemoryStorage({
        clock: () => FIXED_NOW,
        localDateClock: () => FIXED_TODAY,
      });
      let g = createEmptyGraph();
      g = unwrap(
        createDeliverable(g, { id: "deliv_vanity", title: "Bathroom Vanity" }, { now: FIXED_NOW }),
      ).graph;
      g = unwrap(
        createTask(
          g,
          { id: "task_disc", title: "Measure Plumbing Clearance", execution_type: "discovery" },
          { now: FIXED_NOW },
        ),
      ).graph;
      g = unwrap(addFulfills(g, "task_disc", "deliv_vanity")).graph;
      g = unwrap(
        createTask(
          g,
          { id: "task_dup_disc", title: "Check Electrical Load", execution_type: "discovery" },
          { now: FIXED_NOW },
        ),
      ).graph;
      g = unwrap(
        createDeliverable(g, { id: "deliv_panel", title: "Panel Upgrade" }, { now: FIXED_NOW }),
      ).graph;
      g = unwrap(addFulfills(g, "task_dup_disc", "deliv_panel")).graph;
      // task_disc depends on deliv_panel, so adding deliv_panel -> task_disc triggers G_PREC_CYCLE
      g = unwrap(addDependency(g, "task_disc", "deliv_panel")).graph;
      await seedStorage(storage, g);

      const { result } = renderHook(() => useCasaOpsApp(), {
        wrapper: createWrapper({
          storage,
          clock: () => FIXED_NOW,
          localDateClock: () => FIXED_TODAY,
        }),
      });
      await waitFor(() => expect(result.current.bootStatus).toBe("volatile_ready"));

      // 1. commitAtomicGraphChange with suppressRefinementBar: true clears any pre-existing Layer 3 RefinementBar and records Undo
      await act(async () => result.current.handOffEntity("task_disc"));
      expect(result.current.refinement).not.toBeNull();
      expect(result.current.refinement?.canUndo).toBe(true);

      const atomicRes = await act(async () =>
        result.current.commitAtomicGraphChange(
          (graph, ctx) => createTask(graph, { id: "task_atomic", title: "Atomic Step" }, ctx),
          () => ({
            undoLabel: "Create Atomic Step",
            suppressRefinementBar: true,
            refinement: null,
          }),
        ),
      );
      expect(atomicRes.ok).toBe(true);
      expect(result.current.graph.tasks.task_atomic?.title).toBe("Atomic Step");
      expect(result.current.refinement).toBeNull();

      // Undo reverts the atomic change without mounting Layer 3 RefinementBar
      const undoneAtomic = await act(async () => result.current.undoLastAction());
      expect(undoneAtomic).toBe(true);
      expect(result.current.graph.tasks.task_atomic).toBeUndefined();
      expect(result.current.refinement).toBeNull();

      // 2. commitAtomicGraphChange on G_PREC_CYCLE returns structured domainError without firing global errorNotice
      const cycleAtomicRes = await act(async () =>
        result.current.commitAtomicGraphChange(
          (graph) => addDependency(graph, "task_dup_disc", "deliv_panel"),
          () => ({
            undoLabel: "Add cycle",
            refinement: null,
          }),
        ),
      );
      expect(cycleAtomicRes.ok).toBe(false);
      if (!cycleAtomicRes.ok) {
        expect(cycleAtomicRes.domainError?.code).toBe("G_PREC_CYCLE");
        expect(cycleAtomicRes.message.length).toBeGreaterThan(0);
      }
      expect(result.current.errorNotice).toBeNull();

      // 3. switchDiscoveryFulfillsToPrerequisite with suppressRefinementBar: true removes FULFILLS & adds DEPENDS_ON(deliv, disc)
      const switchRes = await act(async () =>
        result.current.switchDiscoveryFulfillsToPrerequisite("task_disc", "deliv_vanity", {
          suppressRefinementBar: true,
        }),
      );
      expect(switchRes.ok).toBe(true);
      expect(
        result.current.graph.edges.fulfills.some(
          (e) => e.task_id === "task_disc" && e.deliverable_id === "deliv_vanity",
        ),
      ).toBe(false);
      expect(
        result.current.graph.edges.depends_on.some(
          (e) => e.from_id === "deliv_vanity" && e.to_id === "task_disc",
        ),
      ).toBe(true);
      expect(result.current.refinement).toBeNull();

      // Undo restores FULFILLS and removes DEPENDS_ON atomically
      await act(async () => result.current.undoLastAction());
      expect(
        result.current.graph.edges.fulfills.some(
          (e) => e.task_id === "task_disc" && e.deliverable_id === "deliv_vanity",
        ),
      ).toBe(true);
      expect(
        result.current.graph.edges.depends_on.some(
          (e) => e.from_id === "deliv_vanity" && e.to_id === "task_disc",
        ),
      ).toBe(false);

      // Non-suppressed switchDiscoveryFulfillsToPrerequisite populates Layer 3 RefinementBar
      const detailSwitchRes = await act(async () =>
        result.current.switchDiscoveryFulfillsToPrerequisite("task_disc", "deliv_vanity"),
      );
      expect(detailSwitchRes.ok).toBe(true);
      expect(result.current.refinement?.summary).toBe(
        'Switched "Measure Plumbing Clearance" to prerequisite for "Bathroom Vanity"',
      );
      await act(async () => result.current.undoLastAction());

      // 4. Cycle-blocked switchDiscoveryFulfillsToPrerequisite aborts cleanly with G_PREC_CYCLE & NO global errorNotice
      const cycleSwitchRes = await act(async () =>
        result.current.switchDiscoveryFulfillsToPrerequisite("task_disc", "deliv_panel"),
      );
      expect(cycleSwitchRes.ok).toBe(false);
      if (!cycleSwitchRes.ok) {
        expect(cycleSwitchRes.domainError?.code).toBe("G_PREC_CYCLE");
        expect(cycleSwitchRes.message.length).toBeGreaterThan(0);
      }
      expect(result.current.errorNotice).toBeNull();

      // 5. unlinkDiscoveryFulfills removes FULFILLS cleanly and supports Layer 3 RefinementBar + Undo
      const unlinkRes = await act(async () =>
        result.current.unlinkDiscoveryFulfills("task_dup_disc", "deliv_panel"),
      );
      expect(unlinkRes.ok).toBe(true);
      expect(
        result.current.graph.edges.fulfills.some(
          (e) => e.task_id === "task_dup_disc" && e.deliverable_id === "deliv_panel",
        ),
      ).toBe(false);
      expect(result.current.refinement?.summary).toBe(
        'Unlinked "Check Electrical Load" from "Panel Upgrade"',
      );
      await act(async () => result.current.undoLastAction());
      expect(
        result.current.graph.edges.fulfills.some(
          (e) => e.task_id === "task_dup_disc" && e.deliverable_id === "deliv_panel",
        ),
      ).toBe(true);
    });
  });

  describe("Cloud Sync integration contracts", () => {
    it("exposes activeStorage and increments localEditSeq only on normal user graph saves", async () => {
      const storage = createCasaOpsMemoryStorage({
        clock: () => FIXED_NOW,
        localDateClock: () => FIXED_TODAY,
      });

      const { result } = renderHook(() => useCasaOpsApp(), {
        wrapper: createWrapper({
          storage,
          clock: () => FIXED_NOW,
          localDateClock: () => FIXED_TODAY,
        }),
      });

      await waitFor(() => {
        expect(result.current.bootStatus).toBe("volatile_empty");
      });

      expect(result.current.activeStorage).toBe(storage);
      expect(result.current.localEditSeq).toBe(0);

      // loadSampleHousehold must NOT increment localEditSeq
      await act(async () => {
        await result.current.loadSampleHousehold();
      });
      expect(result.current.localEditSeq).toBe(0);
      expect(result.current.isDemoActive).toBe(true);

      // reloadFromStorage({ clearDemoFlag: true }) clears demo flag without incrementing localEditSeq
      await act(async () => {
        await result.current.reloadFromStorage({ clearDemoFlag: true });
      });
      expect(result.current.isDemoActive).toBe(false);
      expect(result.current.localEditSeq).toBe(0);

      // Normal user save MUST increment localEditSeq
      await act(async () => {
        await result.current.createSpaceEntity({ title: "Basement Utility" });
      });
      expect(result.current.localEditSeq).toBe(1);

      // Import JSON backup must NOT increment localEditSeq
      const exported = await storage.exportJson({ now: FIXED_NOW, local_date: FIXED_TODAY });
      expect(exported.ok).toBe(true);
      if (exported.ok) {
        await act(async () => {
          await result.current.commitImportJson(exported.value.json, {
            expectedRevision: result.current.revision,
            exportCurrentFirst: false,
          });
        });
      }
      expect(result.current.localEditSeq).toBe(1);

      // Restore pre-import backup must NOT increment localEditSeq
      await act(async () => {
        await result.current.confirmRestorePreImportBackup();
      });
      expect(result.current.localEditSeq).toBe(1);

      // Clear local data must NOT increment localEditSeq
      await act(async () => {
        await result.current.confirmClearLocalData();
      });
      expect(result.current.localEditSeq).toBe(1);
    });

    it("handles SNAPSHOT_UPDATED (remote_sync) and METADATA_UPDATED (sync_watermark_updated / pre_import_backup_saved) cleanly without error notices", async () => {
      const inner = createCasaOpsMemoryStorage({
        clock: () => FIXED_NOW,
        localDateClock: () => FIXED_TODAY,
      });
      const initialGraph = unwrap(
        createTask(
          createEmptyGraph(),
          { id: "tk_a", title: "Initial Task" },
          {
            now: FIXED_NOW,
            nextId: () => "tk_a",
          },
        ),
      ).graph;
      await seedStorage(inner, initialGraph);

      const { adapter, emit } = createSubscribableAdapterWrapper(inner);

      const { result } = renderHook(() => useCasaOpsApp(), {
        wrapper: createWrapper({
          storage: adapter,
          clock: () => FIXED_NOW,
          localDateClock: () => FIXED_TODAY,
        }),
      });

      await waitFor(() => {
        expect(result.current.graph.tasks.tk_a?.title).toBe("Initial Task");
      });

      const remoteGraph = unwrap(
        createTask(
          createEmptyGraph(),
          { id: "tk_b", title: "Remote Synced Task" },
          {
            now: FIXED_NOW,
            nextId: () => "tk_b",
          },
        ),
      ).graph;
      const applied = await inner.applyRemoteSnapshot(
        createSnapshotEnvelope(remoteGraph, FIXED_NOW),
        {
          household_id: "home",
          household_name: "North House",
          base_sync_revision: 4,
          last_synced_at: FIXED_NOW,
          last_synced_by_uid: "uid_sam",
          last_synced_by_label: "Sam",
        },
        { save_pre_import_backup: true, now: FIXED_NOW },
      );
      expect(applied.ok).toBe(true);

      act(() => {
        emit({
          type: "SNAPSHOT_UPDATED",
          source_tab_id: "tab_other",
          revision: applied.ok ? applied.value.meta.revision : 2,
          cause: "remote_sync",
        });
      });

      await waitFor(() => {
        expect(result.current.graph.tasks.tk_b?.title).toBe("Remote Synced Task");
      });
      expect(result.current.errorNotice).toBeNull();
      expect(result.current.localEditSeq).toBe(0);
      expect(result.current.preImportBackup).not.toBeNull();

      act(() => {
        emit({
          type: "METADATA_UPDATED",
          source_tab_id: "tab_other",
          revision: result.current.revision,
          cause: "sync_watermark_updated",
        });
        emit({
          type: "METADATA_UPDATED",
          source_tab_id: "tab_other",
          revision: result.current.revision,
          cause: "pre_import_backup_saved",
        });
      });

      expect(result.current.errorNotice).toBeNull();
    });

    it("opens rollback confirmation dialog when forceConfirm is true even with 0 unexported changes or post_restore_redo", async () => {
      const inner = createCasaOpsMemoryStorage({
        clock: () => FIXED_NOW,
        localDateClock: () => FIXED_TODAY,
      });
      const initialGraph = unwrap(
        createTask(
          createEmptyGraph(),
          { id: "tk_orig", title: "Original Task" },
          { now: FIXED_NOW },
        ),
      ).graph;
      await seedStorage(inner, initialGraph, FIXED_NOW);
      const { adapter } = createSubscribableAdapterWrapper(inner, {
        persistence_mode: "persistent",
      });

      const { result } = renderHook(() => useCasaOpsApp(), {
        wrapper: createWrapper({
          storage: adapter,
          clock: () => FIXED_NOW,
          localDateClock: () => FIXED_TODAY,
        }),
      });

      await waitFor(() => expect(result.current.bootStatus).toBe("ready"));

      const incomingGraph = unwrap(
        createTask(
          createEmptyGraph(),
          { id: "tk_imp", title: "Imported Task" },
          { now: FIXED_NOW },
        ),
      ).graph;
      const incomingJson = JSON.stringify(createSnapshotEnvelope(incomingGraph, FIXED_NOW));
      await act(async () => {
        const res = await result.current.commitImportJson(incomingJson, {
          expectedRevision: result.current.revision,
          exportCurrentFirst: false,
        });
        expect(res.ok).toBe(true);
      });
      expect(result.current.meta.unexported_change_count).toBe(0);
      expect(result.current.preImportBackup?.kind).toBe("pre_import_backup");

      // With forceConfirm: true and 0 unexported changes, must open rollback confirmation instead of restoring silently
      let restoredImmediately = true;
      await act(async () => {
        restoredImmediately = await result.current.requestRestorePreImportBackup({
          forceConfirm: true,
        });
      });
      expect(restoredImmediately).toBe(false);
      expect(result.current.pendingDialog?.kind).toBe("rollback");
      expect(result.current.graph.tasks.tk_imp).toBeDefined();

      // Confirm restore -> produces post_restore_redo summary
      await act(async () => {
        expect(await result.current.confirmRestorePreImportBackup()).toBe(true);
      });
      expect(result.current.preImportBackup?.kind).toBe("post_restore_redo");

      // With forceConfirm: true on post_restore_redo, must STILL open rollback confirmation
      await act(async () => {
        restoredImmediately = await result.current.requestRestorePreImportBackup({
          forceConfirm: true,
        });
      });
      expect(restoredImmediately).toBe(false);
      expect(result.current.pendingDialog?.kind).toBe("rollback");
      expect(result.current.graph.tasks.tk_orig).toBeDefined();
    });

    it("refreshes metadata only without calling load() or overwriting concurrent local edits, and invalidates demo/undo on remote_sync", async () => {
      const inner = createCasaOpsMemoryStorage({
        clock: () => FIXED_NOW,
        localDateClock: () => FIXED_TODAY,
      });
      const { adapter, emit } = createSubscribableAdapterWrapper(inner, {
        persistence_mode: "persistent",
      });

      const loadSpy = vi.spyOn(adapter, "load");

      const { result } = renderHook(() => useCasaOpsApp(), {
        wrapper: createWrapper({
          storage: adapter,
          clock: () => FIXED_NOW,
          localDateClock: () => FIXED_TODAY,
        }),
      });

      await waitFor(() => expect(result.current.bootStatus).toBe("empty"));

      // Load sample household so isDemoActive is true
      await act(async () => {
        expect(await result.current.loadSampleHousehold()).toBe(true);
      });
      expect(result.current.isDemoActive).toBe(true);

      // Make a local edit that creates an undo snapshot
      await act(async () => {
        const created = await result.current.createSpaceEntity({ title: "Concurrent Local Space" });
        expect(created.ok).toBe(true);
      });
      const callsBeforeMetaReload = loadSpy.mock.calls.length;

      // metadataOnly reload MUST NOT call adapter.load() or overwrite local edits
      await act(async () => {
        await result.current.reloadFromStorage({ metadataOnly: true });
      });
      expect(loadSpy.mock.calls.length).toBe(callsBeforeMetaReload);
      expect(
        Object.values(result.current.graph.spaces).some(
          (space) => space.title === "Concurrent Local Space",
        ),
      ).toBe(true);

      // remote_sync SNAPSHOT_UPDATED clears demo flag and invalidates undoSnapshotRef
      const remoteGraph = unwrap(
        createTask(createEmptyGraph(), { id: "tk_cloud", title: "Cloud Task" }, { now: FIXED_NOW }),
      ).graph;
      const applied = await inner.applyRemoteSnapshot(
        createSnapshotEnvelope(remoteGraph, FIXED_NOW),
        {
          household_id: "home",
          household_name: "North House",
          base_sync_revision: 5,
          last_synced_at: FIXED_NOW,
          last_synced_by_uid: "uid_sam",
          last_synced_by_label: "Sam",
        },
        { save_pre_import_backup: true, now: FIXED_NOW },
      );
      expect(applied.ok).toBe(true);

      act(() => {
        emit({
          type: "SNAPSHOT_UPDATED",
          source_tab_id: "tab_other",
          revision: applied.ok ? applied.value.meta.revision : 99,
          cause: "remote_sync",
        });
      });

      await waitFor(() => {
        expect(result.current.graph.tasks.tk_cloud?.title).toBe("Cloud Task");
      });
      expect(result.current.isDemoActive).toBe(false);
      // Undo from before remote_sync must be invalidated
      expect(await act(async () => result.current.undoLastAction())).toBe(false);
    });

    it("emits onStageChange stages in strict order for commitImportJson when exportCurrentFirst is true or false (AC-3)", async () => {
      const inner = createCasaOpsMemoryStorage({
        clock: () => FIXED_NOW,
        localDateClock: () => FIXED_TODAY,
      });
      const initialGraph = unwrap(
        createTask(createEmptyGraph(), { id: "tk_seed", title: "Seed Task" }, { now: FIXED_NOW }),
      ).graph;
      await seedStorage(inner, initialGraph, FIXED_NOW);

      const events: string[] = [];
      const { adapter } = createSubscribableAdapterWrapper(inner, {
        persistence_mode: "persistent",
        exportJson: async (options) => {
          events.push("adapter.exportJson");
          return inner.exportJson(options);
        },
        commitImport: async (rawJson, options) => {
          events.push("adapter.commitImport");
          return inner.commitImport(rawJson, options);
        },
      });
      const downloadFile = vi.fn();

      const { result } = renderHook(() => useCasaOpsApp(), {
        wrapper: createWrapper({
          storage: adapter,
          clock: () => FIXED_NOW,
          localDateClock: () => FIXED_TODAY,
          downloadFile,
        }),
      });

      await waitFor(() => expect(result.current.bootStatus).toBe("ready"));

      const incomingGraph = unwrap(
        createTask(
          createEmptyGraph(),
          { id: "tk_imported_1", title: "Imported One" },
          { now: FIXED_NOW },
        ),
      ).graph;
      const incomingJson = JSON.stringify(createSnapshotEnvelope(incomingGraph, FIXED_NOW));

      // Case 1: exportCurrentFirst: true -> exporting_safety_copy before exportJson, saving_local before commitImport
      await act(async () => {
        const res = await result.current.commitImportJson(incomingJson, {
          expectedRevision: result.current.revision,
          exportCurrentFirst: true,
          onStageChange: (stage) => {
            events.push(`stage:${stage}`);
          },
        });
        expect(res.ok).toBe(true);
      });

      expect(events).toEqual([
        "stage:exporting_safety_copy",
        "adapter.exportJson",
        "stage:saving_local",
        "adapter.commitImport",
      ]);
      expect(downloadFile).toHaveBeenCalledTimes(1);

      // Case 2: exportCurrentFirst: false -> only saving_local before commitImport
      events.length = 0;
      const secondGraph = unwrap(
        createTask(
          createEmptyGraph(),
          { id: "tk_imported_2", title: "Imported Two" },
          { now: FIXED_NOW },
        ),
      ).graph;
      const secondJson = JSON.stringify(createSnapshotEnvelope(secondGraph, FIXED_NOW));

      await act(async () => {
        const res = await result.current.commitImportJson(secondJson, {
          expectedRevision: result.current.revision,
          exportCurrentFirst: false,
          onStageChange: (stage) => {
            events.push(`stage:${stage}`);
          },
        });
        expect(res.ok).toBe(true);
      });

      expect(events).toEqual(["stage:saving_local", "adapter.commitImport"]);
    });

    it("does not emit saving_local stage when safety-copy export fails during commitImportJson (AC-3)", async () => {
      const inner = createCasaOpsMemoryStorage({
        clock: () => FIXED_NOW,
        localDateClock: () => FIXED_TODAY,
      });
      const initialGraph = unwrap(
        createTask(
          createEmptyGraph(),
          { id: "tk_seed_fail", title: "Seed Task" },
          { now: FIXED_NOW },
        ),
      ).graph;
      await seedStorage(inner, initialGraph, FIXED_NOW);

      const { adapter } = createSubscribableAdapterWrapper(inner, {
        persistence_mode: "persistent",
        exportJson: async () =>
          err({
            code: "STORAGE_UNAVAILABLE",
            message: "Export failed",
          }),
      });

      const { result } = renderHook(() => useCasaOpsApp(), {
        wrapper: createWrapper({
          storage: adapter,
          clock: () => FIXED_NOW,
          localDateClock: () => FIXED_TODAY,
        }),
      });

      await waitFor(() => expect(result.current.bootStatus).toBe("ready"));

      const stages: string[] = [];
      const incomingJson = JSON.stringify(createSnapshotEnvelope(initialGraph, FIXED_NOW));

      await act(async () => {
        const res = await result.current.commitImportJson(incomingJson, {
          expectedRevision: result.current.revision,
          exportCurrentFirst: true,
          onStageChange: (stage) => {
            stages.push(stage);
          },
        });
        expect(res.ok).toBe(false);
      });

      expect(stages).toEqual(["exporting_safety_copy"]);
    });

    it("supports Calendar mutations with atomic Undo, off-week View jump promotion, dated deferral toast, and ledger clear on Clear Local Data (AC-6, AC-7)", async () => {
      window.localStorage.clear();
      const adapter = createCasaOpsMemoryStorage({
        clock: () => FIXED_NOW,
        localDateClock: () => FIXED_TODAY,
      });

      let graph = createEmptyGraph();
      graph = unwrap(
        createTask(
          graph,
          {
            id: "tk_cal_1",
            title: "Plumber visit",
            scheduled_date: FIXED_TODAY,
            follow_up_date: FIXED_TODAY,
          },
          { now: FIXED_NOW },
        ),
      ).graph;
      graph = unwrap(
        createTask(
          graph,
          {
            id: "tk_undated_1",
            title: "Seal grout",
          },
          { now: FIXED_NOW },
        ),
      ).graph;
      graph = unwrap(
        createGate(
          graph,
          {
            id: "gt_cal_1",
            title: "Permit Window",
            unlock_date: FIXED_TODAY,
            ball_in_court: "none",
          },
          { now: FIXED_NOW },
        ),
      ).graph;

      await seedStorage(adapter, graph);

      const { result } = renderHook(() => useCasaOpsApp(), {
        wrapper: createWrapper({
          storage: adapter,
          clock: () => FIXED_NOW,
          localDateClock: () => FIXED_TODAY,
        }),
      });

      await waitFor(() => expect(result.current.bootStatus).toBe("volatile_ready"));

      // Persist reminder preference & dismiss daily banner in ledger
      act(() => {
        result.current.updateReminderPrefs({ scheduled_lead_days: 0 });
        result.current.dismissDailyReminderBanner();
      });
      expect(result.current.reminderPrefs.scheduled_lead_days).toBe(0);
      expect(result.current.reminderLedger.banner_dismissed).toBe(true);

      // Reschedule coalesced card (target: both) off-week -> includes View <Date> promotion + Undo
      const fakeTaskCard = {
        card_id: `tk_cal_1:${FIXED_TODAY}`,
        entity_id: "tk_cal_1",
        entity_type: "task" as const,
        date: FIXED_TODAY,
        primary_kind: "scheduled" as const,
        kinds: ["scheduled", "follow_up"] as const,
        title: "Plumber visit",
        effective_priority: "P3" as const,
        is_priority_inherited: false,
        blast_radius_total: 0,
        ball_in_court: "me" as const,
        execution_type: null,
        is_completed: false,
        is_blocked: false,
        is_ready_to_unlock: false,
        open_child_count: 0,
        locked_sub_gate_count: 0,
        is_delegated_gate: false,
        conflict: null,
        blocked_context: null,
        is_overdue: false,
        is_today: true,
        is_recurring: false,
        schedule_summary: null,
        is_recurring_occurrence: false,
      };

      expect(
        await act(async () =>
          result.current.rescheduleCalendarCard({
            card: fakeTaskCard,
            target: "both",
            nextDate: "2026-04-28",
          }),
        ),
      ).toBe(true);
      expect(result.current.graph.tasks.tk_cal_1?.scheduled_date).toBe("2026-04-28");
      expect(result.current.graph.tasks.tk_cal_1?.follow_up_date).toBe("2026-04-28");
      expect(result.current.refinement?.promotions).toEqual([
        expect.objectContaining({
          kind: "jump_calendar_date",
          calendarDate: "2026-04-28",
        }),
      ]);

      // Atomic Undo reverts both fields at once
      expect(await act(async () => result.current.undoLastAction())).toBe(true);
      expect(result.current.graph.tasks.tk_cal_1?.scheduled_date).toBe(FIXED_TODAY);
      expect(result.current.graph.tasks.tk_cal_1?.follow_up_date).toBe(FIXED_TODAY);

      // Clear check-in only (does NOT complete task!)
      expect(await act(async () => result.current.clearCalendarCheckIn(fakeTaskCard))).toBe(true);
      expect(result.current.graph.tasks.tk_cal_1?.follow_up_date).toBeNull();
      expect(result.current.graph.tasks.tk_cal_1?.status).toBe("todo");

      // Schedule existing undated task
      expect(
        await act(async () => result.current.scheduleExistingTask("tk_undated_1", FIXED_TODAY)),
      ).toBe(true);
      expect(result.current.graph.tasks.tk_undated_1?.scheduled_date).toBe(FIXED_TODAY);

      // Deferring a dated task surfaces the §5.2 Calendar & reminders notice
      expect(await act(async () => result.current.confirmDeferEntity("tk_cal_1"))).toBe(true);
      expect(result.current.refinement?.summary).toContain(
        "Deferred — hidden from Calendar and reminders until resumed.",
      );

      // Clearing a passive Gate's unlock date keeps Gate locked and notes Passive Watch
      const fakeGateCard = {
        ...fakeTaskCard,
        card_id: `gt_cal_1:${FIXED_TODAY}`,
        entity_id: "gt_cal_1",
        entity_type: "gate" as const,
        primary_kind: "gate_unlock" as const,
        kinds: ["gate_unlock"] as const,
        title: "Permit Window",
        ball_in_court: "none" as const,
      };
      expect(
        await act(async () =>
          result.current.rescheduleCalendarCard({
            card: fakeGateCard,
            target: "primary",
            nextDate: null,
          }),
        ),
      ).toBe(true);
      expect(result.current.graph.gates.gt_cal_1?.unlock_date).toBeNull();
      expect(result.current.graph.gates.gt_cal_1?.status).toBe("locked");
      expect(result.current.refinement?.summary).toContain("Passive Watch");

      // Clear Local Data resets reminderLedger while preserving reminderPrefs (§3.1)
      expect(await act(async () => result.current.confirmClearLocalData())).toBe(true);
      expect(result.current.reminderLedger.banner_dismissed).toBe(false);
      expect(result.current.reminderLedger.notified_keys).toEqual([]);
      expect(result.current.reminderPrefs.scheduled_lead_days).toBe(0);
    });
  });

  describe("Recurring maintenance actions & OccurrenceNotePopover (AC-4, AC-7)", () => {
    it("commits completeRecurringTask with [Add note], [View <date>], and [Undo], edits note via OccurrenceNotePopover, skips, creates done today, reverts, and atomically resumes/reopens", async () => {
      const storage = createCasaOpsMemoryStorage({
        clock: () => FIXED_NOW,
        localDateClock: () => FIXED_TODAY,
      });
      let g = createEmptyGraph();
      g = unwrap(
        createTask(
          g,
          {
            id: "tk_rec_1",
            title: "Replace HVAC Filter",
            scheduled_date: FIXED_TODAY,
            recurrence: { mode: "after_completion", interval: 3, unit: "month" },
          },
          { now: FIXED_NOW },
        ),
      ).graph;
      g = unwrap(
        createTask(
          g,
          {
            id: "tk_rec_paused",
            title: "Descale Coffee Maker",
            scheduled_date: "2026-09-01",
            recurrence: { mode: "after_completion", interval: 2, unit: "month" },
          },
          { now: FIXED_NOW },
        ),
      ).graph;
      g = unwrap(
        transitionStatus(
          g,
          "tk_rec_paused",
          "deferred",
          {
            now: FIXED_NOW,
            nextId: () => "tl_seed_pause",
          },
          FIXED_TODAY,
        ),
      ).graph;
      await seedStorage(storage, g);

      let seq = 0;
      const { result } = renderHook(() => useCasaOpsApp(), {
        wrapper: createWrapper({
          storage,
          clock: () => FIXED_NOW,
          localDateClock: () => FIXED_TODAY,
          idGenerator: () => `gen_rec_${++seq}`,
        }),
      });
      await waitFor(() => expect(result.current.bootStatus).toBe("volatile_ready"));

      // 1. completeRecurringTask with viewDateOnToast emits [Add note] + [View <date>] + [Undo]
      const completed = await act(async () =>
        result.current.completeRecurringTask("tk_rec_1", { viewDateOnToast: true }),
      );
      expect(completed.ok).toBe(true);
      if (!completed.ok) return;
      expect(result.current.refinement?.summary).toContain("Marked done · Next due");
      expect(result.current.refinement?.canUndo).toBe(true);
      expect(result.current.refinement?.promotions).toEqual(
        expect.arrayContaining([
          expect.objectContaining({
            label: "Add note",
            kind: "add_occurrence_note",
            entityId: "tk_rec_1",
            entryId: completed.output.timeline_entry_id,
          }),
          expect.objectContaining({
            kind: "jump_calendar_date",
            calendarDate: completed.output.next_scheduled_date,
          }),
        ]),
      );

      // 2. Open OccurrenceNotePopover via openOccurrenceNotePopover and save note
      act(() => {
        result.current.openOccurrenceNotePopover({
          taskId: "tk_rec_1",
          entryId: completed.output.timeline_entry_id,
        });
      });
      expect(
        screen.getByText("Tip: Save reusable part specs in Description or Specs"),
      ).toBeInTheDocument();
      fireEvent.change(screen.getByRole("textbox", { name: "Maintenance note" }), {
        target: { value: "Installed MERV 11 filter" },
      });
      fireEvent.click(screen.getByRole("button", { name: "Save note" }));
      await waitFor(() => {
        const entry = result.current.graph.timeline.find(
          (e) => e.id === completed.output.timeline_entry_id,
        );
        expect(
          entry?.kind === "system" && entry.event.type === "occurrence_completed"
            ? entry.event.note
            : undefined,
        ).toBe("Installed MERV 11 filter");
      });

      // 3. skipRecurringTask advances due date & undoLatestRecurringOccurrence reverts it
      const skipped = await act(async () => result.current.skipRecurringTask("tk_rec_1"));
      expect(skipped.ok).toBe(true);
      expect(result.current.refinement?.summary).toContain("Skipped cycle · Next due");

      const reverted = await act(async () =>
        result.current.undoLatestRecurringOccurrence("tk_rec_1"),
      );
      expect(reverted.ok).toBe(true);
      if (reverted.ok) {
        expect(reverted.output.restored_scheduled_date).toBe(true);
      }

      // 4. createRecurringTaskDoneToday creates routine + initial completion atomically
      const created = await act(async () =>
        result.current.createRecurringTaskDoneToday({
          title: "Test Smoke Alarms",
          recurrence: { mode: "after_completion", interval: 6, unit: "month" },
          completion_note: "Replaced 9V batteries",
        }),
      );
      expect(created.ok).toBe(true);
      expect(result.current.refinement?.summary).toContain("Marked done · Next due");

      // 5. resumeOrReopenRoutine atomically transitions status + scheduled_date with single Undo
      const resumed = await act(async () =>
        result.current.resumeOrReopenRoutine("tk_rec_paused", FIXED_TODAY),
      );
      expect(resumed.ok).toBe(true);
      expect(result.current.graph.tasks.tk_rec_paused?.status).toBe("todo");
      expect(result.current.graph.tasks.tk_rec_paused?.scheduled_date).toBe(FIXED_TODAY);

      await act(async () => result.current.undoLastAction());
      expect(result.current.graph.tasks.tk_rec_paused?.status).toBe("deferred");
      expect(result.current.graph.tasks.tk_rec_paused?.scheduled_date).toBe("2026-09-01");

      // 6. Failed save in OccurrenceNotePopover keeps dialog open and preserves draft
      act(() => {
        result.current.openOccurrenceNotePopover({
          taskId: "tk_rec_1",
          entryId: "missing_entry_id",
        });
      });
      const failedBox = screen.getByRole("textbox", { name: "Maintenance note" });
      fireEvent.change(failedBox, { target: { value: "Unsaved draft text" } });
      fireEvent.click(screen.getByRole("button", { name: "Save note" }));
      await waitFor(() => expect(result.current.errorNotice).not.toBeNull());
      expect(screen.getByRole("dialog", { name: "Add maintenance note" })).toBeInTheDocument();
      expect(screen.getByRole("textbox", { name: "Maintenance note" })).toHaveValue(
        "Unsaved draft text",
      );
    });
  });
});

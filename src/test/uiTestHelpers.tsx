import { vi } from "vitest";
import {
  createEmptyGraph,
  deriveGraphState,
  err,
  evaluateBackupFreshness,
  resolveBackupMetadata,
} from "../domain";
import { DEFAULT_FOCUS_SESSION_STATE } from "../ui/focus/filters";
import type { CasaOpsAppContextValue } from "../ui/state/context";
import { DEFAULT_NOW, DEFAULT_TODAY } from "./domainFixtures";

export function createMockAppContext(
  overrides: Partial<CasaOpsAppContextValue> = {},
): CasaOpsAppContextValue {
  const graph = overrides.graph ?? createEmptyGraph();
  const today = overrides.today ?? DEFAULT_TODAY;
  const isEmpty =
    overrides.isEmpty ??
    (Object.keys(graph.spaces).length === 0 &&
      Object.keys(graph.gates).length === 0 &&
      Object.keys(graph.deliverables).length === 0 &&
      Object.keys(graph.tasks).length === 0 &&
      Object.keys(graph.bundles).length === 0 &&
      Object.keys(graph.contacts).length === 0);

  const derivedResult = overrides.derived !== undefined ? null : deriveGraphState(graph, today);
  if (derivedResult !== null && !derivedResult.ok) {
    throw new Error(`createMockAppContext failed to derive graph: ${derivedResult.error.message}`);
  }
  const derived = overrides.derived ?? (derivedResult?.ok ? derivedResult.value : undefined);
  if (derived === undefined) {
    throw new Error("createMockAppContext failed to resolve derived graph state");
  }

  const meta =
    overrides.meta ??
    resolveBackupMetadata({
      rawMeta: null,
      hasCurrentSnapshot: !isEmpty,
      fallbackTimestamp: DEFAULT_NOW,
      computedChecksum: null,
    }).meta;
  const persistenceMode = overrides.persistenceMode ?? "persistent";

  const freshnessResult =
    overrides.freshness !== undefined
      ? null
      : evaluateBackupFreshness(meta, DEFAULT_NOW, {
          persistence_mode: persistenceMode,
        });
  if (freshnessResult !== null && !freshnessResult.ok) {
    throw new Error(
      `createMockAppContext failed to evaluate backup freshness: ${freshnessResult.error.message}`,
    );
  }
  const freshness =
    overrides.freshness ?? (freshnessResult?.ok ? freshnessResult.value : undefined);
  if (freshness === undefined) {
    throw new Error("createMockAppContext failed to resolve backup freshness state");
  }

  return {
    bootStatus: isEmpty ? "empty" : "ready",
    bootError: null,
    graph,
    derived,
    today,
    revision: 1,
    meta,
    freshness,
    persistenceMode,
    isEmpty,
    unsavedState: null,
    databaseVersionChanged: false,
    errorNotice: null,
    dismissErrorNotice: vi.fn(),
    isDemoActive: false,
    isDemoBannerDismissed: false,
    isUnmodifiedDemo: false,
    dismissDemoBanner: vi.fn(),
    preImportBackup: null,
    route: { pillar: "focus", focusSegment: "do-now", inspectId: null },
    drawerStack: [],
    drawerScrollTarget: null,
    navigatePillar: vi.fn(),
    navigateFocusSegment: vi.fn(),
    inspectEntity: vi.fn(),
    pushInspectEntity: vi.fn(),
    popInspectEntity: vi.fn(),
    closeInspectEntity: vi.fn(),
    clearDrawerScrollTarget: vi.fn(),
    focusSession: DEFAULT_FOCUS_SESSION_STATE,
    updateFocusSession: vi.fn(),
    filterFocusToSpace: vi.fn(),
    quickSearchOpen: false,
    quickSearchOptions: {},
    openQuickSearch: vi.fn(),
    closeQuickSearch: vi.fn(),
    importModalOpen: false,
    openImportModal: vi.fn(),
    closeImportModal: vi.fn(),
    captureContext: null,
    openCapture: vi.fn(),
    closeCapture: vi.fn(),
    refinement: null,
    refinementAutoDismissMs: 8000,
    dismissRefinement: vi.fn(),
    isRefinementNoteFocused: false,
    setRefinementNoteFocused: vi.fn(),
    pendingDialog: null,
    closePendingDialog: vi.fn(),
    completeOrUnlock: vi.fn(async () => true),
    reopenEntity: vi.fn(async () => true),
    handOffEntity: vi.fn(async () => true),
    takeTurnEntity: vi.fn(async () => true),
    updateCheckInDates: vi.fn(async () => true),
    addNoteToEntity: vi.fn(async () => true),
    dismissCancellationReviewItem: vi.fn(async () => true),
    dismissAllCancellationReviews: vi.fn(async () => true),
    resumeDeferredTargets: vi.fn(async () => true),
    requestDeferEntity: vi.fn(async () => true),
    confirmDeferEntity: vi.fn(async () => true),
    requestCancelEntity: vi.fn(async () => true),
    confirmCancelEntity: vi.fn(async () => true),
    linkContactToEntity: vi.fn(async () => true),
    unlinkContactFromEntity: vi.fn(async () => true),
    updateEntityTitle: vi.fn(async () => true),
    createFallbackEntity: vi.fn(async () => ({ ok: true as const, entityId: "entity_mock_1" })),
    undoLastAction: vi.fn(async () => true),
    loadSampleHousehold: vi.fn(async () => true),
    exportBackupJson: vi.fn(async () => true),
    exportRawRecoveryJson: vi.fn(async () => true),
    dismissBackupNudge: vi.fn(async () => undefined),
    previewImportJson: vi.fn(async () =>
      err({
        code: "INVALID_JSON" as const,
        message: "Mock preview not configured",
        recoverable: true,
      }),
    ),
    commitImportJson: vi.fn(async () => ({ ok: true as const, preImportBackupSaved: true })),
    requestRestorePreImportBackup: vi.fn(async () => true),
    confirmRestorePreImportBackup: vi.fn(async () => true),
    clearSampleData: vi.fn(async () => true),
    requestClearLocalData: vi.fn(),
    confirmClearLocalData: vi.fn(async () => true),
    retrySaveUnsaved: vi.fn(async () => true),
    downloadUnsavedBackup: vi.fn(() => true),
    requestDiscardUnsaved: vi.fn(),
    confirmDiscardUnsaved: vi.fn(async () => true),
    reloadFromStorage: vi.fn(async () => undefined),
    ...overrides,
  };
}

export function mockViewport(mode: "mobile" | "desktop"): () => void {
  const originalDescriptor = Object.getOwnPropertyDescriptor(window, "matchMedia");
  const isDesktop = mode === "desktop";

  const mockMatchMedia = vi.fn((query: string): MediaQueryList => {
    const matches = query.includes("min-width: 768px") ? isDesktop : !isDesktop;
    return {
      matches,
      media: query,
      onchange: null,
      addListener: vi.fn(),
      removeListener: vi.fn(),
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
      dispatchEvent: vi.fn(() => false),
    };
  });

  Object.defineProperty(window, "matchMedia", {
    configurable: true,
    writable: true,
    value: mockMatchMedia,
  });

  return () => {
    if (originalDescriptor !== undefined) {
      Object.defineProperty(window, "matchMedia", originalDescriptor);
    } else {
      Object.defineProperty(window, "matchMedia", {
        configurable: true,
        writable: true,
        value: undefined,
      });
    }
  };
}

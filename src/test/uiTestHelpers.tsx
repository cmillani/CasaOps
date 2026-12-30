import { vi } from "vitest";
import {
  createEmptyGraph,
  DEFAULT_REMINDER_PREFERENCES,
  deriveGraphState,
  err,
  evaluateBackupFreshness,
  evaluateReminders,
  resolveBackupMetadata,
} from "../domain";
import { InMemoryBlueprintMediaStore } from "../storage";
import { DEFAULT_EXPLORE_SESSION_STATE } from "../ui/explore/sessionState";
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

  const reminderPrefs = overrides.reminderPrefs ?? DEFAULT_REMINDER_PREFERENCES;
  const reminderEvaluation =
    overrides.reminderEvaluation ?? evaluateReminders(graph, derived, today, reminderPrefs);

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

  const defaultCommitAtomicGraphChange: CasaOpsAppContextValue["commitAtomicGraphChange"] = vi.fn(
    async (mutate) => {
      const result = mutate(graph, { now: DEFAULT_NOW, nextId: () => "mock_id_1" }, today);
      if (!result.ok) {
        return {
          ok: false as const,
          domainError: result.error,
          message: result.error.message,
        };
      }
      return { ok: true as const, output: result.value };
    },
  );

  return {
    bootStatus: isEmpty ? "empty" : "ready",
    bootError: null,
    activeStorage: null,
    mediaStore: overrides.mediaStore ?? new InMemoryBlueprintMediaStore(),
    mediaRevision: 0,
    localEditSeq: 0,
    graph,
    derived,
    today,
    clock: () => DEFAULT_NOW,
    idGenerator: vi.fn(() => "mock_id_1"),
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
    route: {
      pillar: "focus",
      focusMode: "queues",
      focusSegment: "do-now",
      calendarStart: null,
      explorePerspective: "spaces",
      inspectId: null,
      graphFocusId: null,
      graphMode: null,
    },
    drawerStack: [],
    graphFocusStack: [],
    drawerScrollTarget: null,
    isDrawerDirty: false,
    setDrawerDirty: vi.fn(),
    lastExternalSyncSeq: 0,
    lastLocalDeletedIds: [],
    navigatePillar: vi.fn(),
    navigateFocusSegment: vi.fn(),
    navigateFocusQueues: vi.fn(),
    navigateFocusCalendar: vi.fn(),
    navigateFocusRoutines: vi.fn(),
    setCalendarStart: vi.fn(),
    navigateExplorePerspective: vi.fn(),
    navigateToBlueprintMap: vi.fn(),
    navigateToSpacesList: vi.fn(),
    blueprintPickEntityId: null,
    startLinkOnMap: vi.fn(),
    clearLinkOnMap: vi.fn(),
    navigateToGraph: vi.fn(),
    pushGraphFocus: vi.fn(),
    popGraphFocus: vi.fn(),
    setGraphFocus: vi.fn(),
    setGraphMode: vi.fn(),
    pruneGraphFocusIds: vi.fn(() => ({ removedFocusId: null, nextFocusId: null })),
    inspectEntity: vi.fn(),
    pushInspectEntity: vi.fn(),
    popInspectEntity: vi.fn(),
    closeInspectEntity: vi.fn(),
    clearDrawerScrollTarget: vi.fn(),
    focusSession: DEFAULT_FOCUS_SESSION_STATE,
    updateFocusSession: vi.fn(),
    exploreSession: DEFAULT_EXPLORE_SESSION_STATE,
    updateExploreSession: vi.fn(),
    filterFocusToSpace: vi.fn(),
    quickSearchOpen: false,
    quickSearchOptions: {},
    openQuickSearch: vi.fn(),
    closeQuickSearch: vi.fn(),
    importModalOpen: false,
    importModalMode: "full",
    openImportModal: vi.fn(),
    openImportMediaOnlyModal: vi.fn(),
    closeImportModal: vi.fn(),
    captureContext: null,
    openCapture: vi.fn(),
    closeCapture: vi.fn(),
    discoveryExpansionTaskId: null,
    openDiscoveryExpansion: vi.fn(),
    closeDiscoveryExpansion: vi.fn(),
    hasLayer4ModalOpen: false,
    bulkWireModal: null,
    openBulkWireModal: vi.fn(),
    closeBulkWireModal: vi.fn(),
    deleteEntityModalId: null,
    openDeleteEntityModal: vi.fn(),
    closeDeleteEntityModal: vi.fn(),
    createModal: null,
    openCreateModal: vi.fn(),
    closeCreateModal: vi.fn(),
    specsPreviewTarget: null,
    openSpecsPreview: vi.fn(),
    closeSpecsPreview: vi.fn(),
    refinement: null,
    refinementAutoDismissMs: 8000,
    dismissRefinement: vi.fn(),
    isRefinementNoteFocused: false,
    setRefinementNoteFocused: vi.fn(),
    restoredTimelineDraft: null,
    clearRestoredTimelineDraft: vi.fn(),
    restoredRefinementNote: null,
    clearRestoredRefinementNote: vi.fn(),
    pendingDialog: null,
    closePendingDialog: vi.fn(),
    copyText: vi.fn(async () => true),
    commitAtomicGraphChange: defaultCommitAtomicGraphChange,
    completeOrUnlock: vi.fn(async () => true),
    setTaskOrDeliverableInProgress: vi.fn(async () => true),
    reopenEntity: vi.fn(async () => true),
    handOffEntity: vi.fn(async () => true),
    takeTurnEntity: vi.fn(async () => true),
    setEntityBallInCourt: vi.fn(async () => true),
    setEntityParent: vi.fn(async () => true),
    updateCheckInDates: vi.fn(async () => true),
    updateGateUnlockDate: vi.fn(async () => true),
    switchDiscoveryFulfillsToPrerequisite: vi.fn(async () => ({
      ok: true as const,
      output: { graph },
    })),
    unlinkDiscoveryFulfills: vi.fn(async () => ({ ok: true as const, output: { graph } })),
    addNoteToEntity: vi.fn(async () => true),
    undoRefinementNote: vi.fn(async () => true),
    dismissCancellationReviewItem: vi.fn(async () => true),
    dismissAllCancellationReviews: vi.fn(async () => true),
    resumeDeferredTargets: vi.fn(async () => true),
    requestDeferEntity: vi.fn(async () => true),
    confirmDeferEntity: vi.fn(async () => true),
    requestCancelEntity: vi.fn(async () => true),
    confirmCancelEntity: vi.fn(async () => true),
    linkContactToEntity: vi.fn(async () => true),
    unlinkContactFromEntity: vi.fn(async () => true),
    updateBundleVendorRole: vi.fn(async () => true),
    rejectOtherBundleCandidates: vi.fn(async () => true),
    updateEntityTitle: vi.fn(async () => true),
    updateSpaceFields: vi.fn(async () => true),
    updateGateFields: vi.fn(async () => true),
    updateDeliverableFields: vi.fn(async () => true),
    updateTaskFields: vi.fn(async () => true),
    updateBundleFields: vi.fn(async () => true),
    updateContactFields: vi.fn(async () => true),
    addDependencyEdge: vi.fn(async () => true),
    removeDependencyEdge: vi.fn(async () => true),
    addFulfillsEdge: vi.fn(async () => true),
    removeFulfillsEdge: vi.fn(async () => true),
    addAdvancesEdge: vi.fn(async () => true),
    removeAdvancesEdge: vi.fn(async () => true),
    addInSpaceEdge: vi.fn(async () => true),
    removeInSpaceEdge: vi.fn(async () => true),
    addInBundleEdge: vi.fn(async () => true),
    removeInBundleEdge: vi.fn(async () => true),
    addRelationshipEdges: vi.fn(async () => true),
    addSpaceSpec: vi.fn(async () => true),
    updateSpaceSpec: vi.fn(async () => true),
    removeSpaceSpec: vi.fn(async () => true),
    commitBulkWireGateToBundle: vi.fn(async () => ({
      ok: true as const,
      output: { graph, wired_ids: [], already_linked_ids: [] },
    })),
    deleteEntityWithPolicy: vi.fn(async () => ({ ok: true as const, deletedIds: [] })),
    updateFixtureFields: vi.fn(async () => true),
    addTargetsEdge: vi.fn(async () => true),
    removeTargetsEdge: vi.fn(async () => true),
    putBlueprintMedia: vi.fn(async () => true),
    addBlueprintFloor: vi.fn(async () => ({ ok: true as const, floorId: "floor_mock_1" })),
    replaceBlueprintFloorMedia: vi.fn(async () => ({
      ok: true as const,
      flaggedCount: 0,
      isSameHash: false,
    })),
    applyBlueprintDetection: vi.fn(async () => ({ ok: true as const })),
    renameBlueprintFloor: vi.fn(async () => true),
    reorderBlueprintFloors: vi.fn(async () => true),
    deleteBlueprintFloor: vi.fn(async () => true),
    confirmBlueprintRegion: vi.fn(async () => true),
    rejectBlueprintRegion: vi.fn(async () => true),
    keepBlueprintRegion: vi.fn(async () => true),
    acceptAllBlueprintReview: vi.fn(async () => ({
      ok: true as const,
      confirmedCount: 0,
      keptCount: 0,
      skippedNeedsSpaceCount: 0,
    })),
    updateBlueprintRegionGeometry: vi.fn(async () => true),
    updateBlueprintRegionMeta: vi.fn(async () => true),
    deleteBlueprintRegion: vi.fn(async () => true),
    createDrawnBlueprintRoom: vi.fn(async () => ({ ok: true as const, regionId: "region_mock_1" })),
    createDrawnBlueprintComponent: vi.fn(async () => ({
      ok: true as const,
      regionId: "region_mock_1",
      fixtureId: "fixture_mock_1",
    })),
    bindBlueprintRoomToSpace: vi.fn(async () => true),
    createFixtureForBlueprintRegion: vi.fn(async () => true),
    moveBlueprintFixtureToSpace: vi.fn(async () => true),
    applyBlueprintMapLink: vi.fn(async () => ({ ok: true as const })),
    addBlueprintWorkOnFixture: vi.fn(async () => ({
      ok: true as const,
      taskId: "task_mock_1",
      deliverableId: "deliv_mock_1",
      createdDeliverable: true,
    })),
    createSpaceEntity: vi.fn(async () => ({ ok: true as const, entityId: "space_mock_1" })),
    createBundleEntity: vi.fn(async () => ({ ok: true as const, entityId: "bundle_mock_1" })),
    createContactEntity: vi.fn(async () => ({ ok: true as const, entityId: "contact_mock_1" })),
    undoLastAction: vi.fn(async () => true),
    loadSampleHousehold: vi.fn(async () => true),
    estimateBackupMediaExport: vi.fn(async () => null),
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
    importMediaOnlyJson: vi.fn(async () => ({
      ok: true as const,
      importedCount: 0,
      skippedUnmatchedCount: 0,
      skippedInvalidHashCount: 0,
    })),
    requestRestorePreImportBackup: vi.fn(
      async (_options?: { readonly forceConfirm?: boolean }) => true,
    ),
    confirmRestorePreImportBackup: vi.fn(async () => true),
    clearSampleData: vi.fn(async () => true),
    requestClearLocalData: vi.fn(),
    confirmClearLocalData: vi.fn(async () => true),
    retrySaveUnsaved: vi.fn(async () => true),
    downloadUnsavedBackup: vi.fn(() => true),
    requestDiscardUnsaved: vi.fn(),
    confirmDiscardUnsaved: vi.fn(async () => true),
    reloadFromStorage: vi.fn(
      async (_options?: {
        readonly metadataOnly?: boolean;
        readonly clearDemoFlag?: boolean;
        readonly isExternalSync?: boolean;
        readonly suppressExternalSyncToast?: boolean;
      }) => undefined,
    ),
    reminderPrefs,
    reminderLedger: {
      date: today,
      notified_keys: [],
      banner_dismissed: false,
    },
    reminderEvaluation,
    reminderPermission: "default",
    reminderStatusMessage: null,
    reminderSettingsOpen: false,
    reminderSettingsTriggerRef: { current: null },
    openReminderSettings: vi.fn(),
    closeReminderSettings: vi.fn(),
    updateReminderPrefs: vi.fn(),
    toggleBrowserAlerts: vi.fn(async () => {}),
    sendTestBrowserAlert: vi.fn(),
    dismissDailyReminderBanner: vi.fn(),
    setInitialSyncLoading: vi.fn(),
    rescheduleCalendarCard: vi.fn(async () => true),
    scheduleExistingTask: vi.fn(async () => true),
    clearCalendarCheckIn: vi.fn(async () => true),
    completeRecurringTask: vi.fn(async () => ({
      ok: false as const,
      message: "Mock completeRecurringTask not configured",
    })),
    skipRecurringTask: vi.fn(async () => ({
      ok: false as const,
      message: "Mock skipRecurringTask not configured",
    })),
    createRecurringTaskDoneToday: vi.fn(async () => ({
      ok: false as const,
      message: "Mock createRecurringTaskDoneToday not configured",
    })),
    editRecurringOccurrenceNote: vi.fn(async () => ({ ok: true as const, output: { graph } })),
    undoLatestRecurringOccurrence: vi.fn(async () => ({
      ok: false as const,
      message: "Mock undoLatestRecurringOccurrence not configured",
    })),
    resumeOrReopenRoutine: vi.fn(async () => ({ ok: true as const, output: { graph } })),
    openOccurrenceNotePopover: vi.fn(),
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

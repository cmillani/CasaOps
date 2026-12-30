import { useCallback } from "react";
import { createSnapshotEnvelope, formatSnapshotForExport, type Result } from "../../domain";
import {
  buildExportEnvelopeWithMedia,
  type CasaOpsPayloadSummary,
  clearReminderLedger,
  estimateMediaExport,
  hydrateImportedMedia,
  type ImportPreview,
  importMediaOnlyFromBackupJson,
  type MediaExportPlan,
  type StorageError,
} from "../../storage";
import {
  type CasaOpsProviderRuntime,
  DATABASE_VERSION_CHANGE_MESSAGE,
  REVISION_CONFLICT_MESSAGE,
  resolveLoadedBootStatus,
  UNSUPPORTED_SCHEMA_WRITE_MESSAGE,
} from "./appProviderRuntime";
import {
  type CommitImportStage,
  getUnsavedStateCopy,
  type RefinementPromotionAction,
  type RefinementState,
  type UnsavedState,
} from "./context";
import { seedSampleBlueprintMedia } from "./sampleBlueprintImages";
import { buildSampleHouseholdGraph, type DemoFlagRecord, writeDemoFlag } from "./sampleHousehold";

export function useBackupAndStorageActions(
  runtime: CasaOpsProviderRuntime,
  isUnmodifiedDemo: boolean,
) {
  const {
    activeStorageRef,
    mediaStoreRef,
    clockRef,
    downloadFileRef,
    effectiveGraphRef,
    revisionRef,
    metaRef,
    bootStatusRef,
    unsavedStateRef,
    databaseVersionChangedRef,
    todayRef,
    preImportBackupRef,
    refinementRef,
    undoSnapshotRef,
    loadSeqRef,
    mountedRef,
    setBootStatus,
    setBootError,
    setPersistedGraph,
    setRevision,
    setMeta,
    setUnsavedState,
    setErrorNotice,
    setDemoFlag,
    setIsDemoBannerDismissed,
    setLocalEditSeq,
    setLastExternalSyncSeq,
    setLastLocalDeletedIds,
    setRefinement,
    setPendingDialog,
    setReminderLedger,
    bumpMediaRevision,
    sweepOrphanedMedia,
    nextRefinementId,
    pruneForGraph,
    refreshPreImportSummary,
    loadFromAdapter,
  } = runtime;

  const loadSampleHousehold = useCallback(async (): Promise<boolean> => {
    if (databaseVersionChangedRef.current) {
      setErrorNotice(DATABASE_VERSION_CHANGE_MESSAGE);
      return false;
    }

    if (bootStatusRef.current === "recovery_unsupported") {
      setErrorNotice(UNSUPPORTED_SCHEMA_WRITE_MESSAGE);
      return false;
    }

    const now = clockRef.current();
    const sampleGraph = buildSampleHouseholdGraph(todayRef.current, now);
    const adapter = activeStorageRef.current;
    const saved = await adapter.save(createSnapshotEnvelope(sampleGraph, now), {
      expected_revision: revisionRef.current,
      now,
    });

    if (!mountedRef.current) {
      return false;
    }

    if (!saved.ok) {
      if (saved.error.code === "REVISION_CONFLICT") {
        await loadFromAdapter(adapter);
        setErrorNotice(REVISION_CONFLICT_MESSAGE);
      } else {
        setErrorNotice(saved.error.message);
      }
      return false;
    }

    loadSeqRef.current += 1;
    unsavedStateRef.current = null;
    setUnsavedState(null);
    setPersistedGraph(sampleGraph);
    effectiveGraphRef.current = sampleGraph;
    revisionRef.current = saved.value.revision;
    setRevision(saved.value.revision);
    metaRef.current = saved.value.meta;
    setMeta(saved.value.meta);
    setErrorNotice(null);
    undoSnapshotRef.current = null;
    refinementRef.current = null;
    setRefinement(null);

    const nextStatus = resolveLoadedBootStatus(sampleGraph, adapter.persistence_mode);
    bootStatusRef.current = nextStatus;
    setBootStatus(nextStatus);

    const flagRecord: DemoFlagRecord = { revision: saved.value.revision };
    writeDemoFlag(flagRecord);
    setDemoFlag(flagRecord);
    setIsDemoBannerDismissed(false);

    pruneForGraph(sampleGraph);
    await seedSampleBlueprintMedia(mediaStoreRef.current);
    if (mountedRef.current) {
      bumpMediaRevision();
      await sweepOrphanedMedia();
    }
    return true;
  }, [bumpMediaRevision, loadFromAdapter, pruneForGraph, sweepOrphanedMedia]);

  const downloadUnsavedBackup = useCallback((): boolean => {
    const dirty = unsavedStateRef.current;
    if (dirty === null) {
      return false;
    }
    const formatted = formatSnapshotForExport(
      createSnapshotEnvelope(dirty.graph, clockRef.current()),
      todayRef.current,
    );
    if (!formatted.ok) {
      setErrorNotice(formatted.error.message);
      return false;
    }
    downloadFileRef.current(formatted.value.filename, formatted.value.json);
    return true;
  }, []);

  const estimateBackupMediaExport = useCallback(async (): Promise<MediaExportPlan | null> => {
    const floorPlans = effectiveGraphRef.current.floor_plans;
    if (floorPlans.length === 0) {
      return null;
    }
    const res = await estimateMediaExport(floorPlans, mediaStoreRef.current);
    if (!res.ok) {
      return null;
    }
    return res.value;
  }, []);

  const exportBackupJson = useCallback(
    async (options?: { readonly includeFloorPlans?: boolean }): Promise<boolean> => {
      const includeFloorPlans = options?.includeFloorPlans ?? true;

      if (unsavedStateRef.current !== null) {
        const okDownload = downloadUnsavedBackup();
        if (okDownload) {
          const notice: RefinementState = {
            id: nextRefinementId(),
            summary: "Backup downloaded",
            targetEntityId: null,
            targetEntityType: null,
            showDatePresets: false,
            showNoteAction: false,
            canUndo: false,
            undoLabel: null,
            promotions: [],
          };
          refinementRef.current = notice;
          setRefinement(notice);
        }
        return okDownload;
      }

      const currentGraph = effectiveGraphRef.current;
      const now = clockRef.current();
      let mediaEnvelopeJson: string | null = null;
      let mediaFilename: string | null = null;
      let missingFloorCount = 0;

      if (includeFloorPlans && currentGraph.floor_plans.length > 0) {
        const envelope = createSnapshotEnvelope(currentGraph, now);
        const built = await buildExportEnvelopeWithMedia(envelope, mediaStoreRef.current, {
          includeFloorPlans: true,
        });
        if (!mountedRef.current) {
          return false;
        }
        if (!built.ok) {
          setErrorNotice(built.error.message);
          return false;
        }
        missingFloorCount = built.value.missing_floor_count;
        if (built.value.included_media_count > 0) {
          const formatted = formatSnapshotForExport(built.value.envelope, todayRef.current);
          if (!formatted.ok) {
            setErrorNotice(formatted.error.message);
            return false;
          }
          mediaEnvelopeJson = JSON.stringify(built.value.envelope, null, 2);
          mediaFilename = formatted.value.filename;
        }
      }

      const adapter = activeStorageRef.current;
      const exported = await adapter.exportJson({
        now,
        local_date: todayRef.current,
      });

      if (!mountedRef.current) {
        return false;
      }

      if (!exported.ok) {
        setErrorNotice(exported.error.message);
        return false;
      }

      downloadFileRef.current(
        mediaFilename ?? exported.value.filename,
        mediaEnvelopeJson ?? exported.value.json,
      );
      metaRef.current = exported.value.meta;
      setMeta(exported.value.meta);
      revisionRef.current = exported.value.revision;
      setRevision(exported.value.revision);

      const skippedSuffix =
        missingFloorCount > 0
          ? ` (${missingFloorCount} floor ${missingFloorCount === 1 ? "image was" : "images were"} not on this device and skipped)`
          : "";
      const notice: RefinementState = {
        id: nextRefinementId(),
        summary: exported.value.metadata_updated
          ? `Backup downloaded${skippedSuffix}`
          : `Backup downloaded${skippedSuffix} — local backup timestamp will update on next save`,
        targetEntityId: null,
        targetEntityType: null,
        showDatePresets: false,
        showNoteAction: false,
        canUndo: false,
        undoLabel: null,
        promotions: [],
      };
      refinementRef.current = notice;
      setRefinement(notice);
      return true;
    },
    [downloadUnsavedBackup, nextRefinementId],
  );

  const exportRawRecoveryJson = useCallback(async (): Promise<boolean> => {
    const adapter = activeStorageRef.current;
    const exported = await adapter.exportRawStoredJson({ local_date: todayRef.current });
    if (!mountedRef.current) {
      return false;
    }
    if (!exported.ok) {
      setErrorNotice(exported.error.message);
      return false;
    }
    downloadFileRef.current(exported.value.filename, exported.value.json);
    return true;
  }, []);

  const dismissBackupNudge = useCallback(async (): Promise<void> => {
    const res = await activeStorageRef.current.dismissBackupNudge(clockRef.current());
    if (mountedRef.current && res.ok) {
      metaRef.current = res.value;
      setMeta(res.value);
    }
  }, []);

  const previewImportJson = useCallback(
    async (
      rawJson: string,
    ): Promise<Result<ImportPreview<CasaOpsPayloadSummary>, StorageError>> => {
      return activeStorageRef.current.previewImport(rawJson);
    },
    [],
  );

  const commitImportJson = useCallback(
    async (
      rawJson: string,
      options: {
        readonly expectedRevision: number;
        readonly exportCurrentFirst: boolean;
        readonly onStageChange?: (stage: CommitImportStage) => void;
      },
    ): Promise<
      | { readonly ok: true; readonly preImportBackupSaved: boolean }
      | { readonly ok: false; readonly error: StorageError }
    > => {
      if (databaseVersionChangedRef.current) {
        const error: StorageError = {
          code: "DATABASE_VERSION_MISMATCH",
          message: DATABASE_VERSION_CHANGE_MESSAGE,
        };
        setErrorNotice(error.message);
        return { ok: false, error };
      }

      if (bootStatusRef.current === "recovery_unsupported") {
        const error: StorageError = {
          code: "UNSUPPORTED_SCHEMA_VERSION",
          message: UNSUPPORTED_SCHEMA_WRITE_MESSAGE,
        };
        setErrorNotice(error.message);
        return { ok: false, error };
      }

      const adapter = activeStorageRef.current;
      const now = clockRef.current();

      if (options.exportCurrentFirst) {
        options.onStageChange?.("exporting_safety_copy");
        const exported = await adapter.exportJson({ now, local_date: todayRef.current });
        if (!mountedRef.current) {
          return {
            ok: false,
            error: { code: "TRANSACTION_ABORTED", message: "Import aborted." },
          };
        }
        if (!exported.ok) {
          setErrorNotice(exported.error.message);
          return { ok: false, error: exported.error };
        }
        downloadFileRef.current(exported.value.filename, exported.value.json);
        metaRef.current = exported.value.meta;
        setMeta(exported.value.meta);
      }

      options.onStageChange?.("saving_local");
      const committed = await adapter.commitImport(rawJson, {
        expected_revision: options.expectedRevision,
        now,
      });

      if (!mountedRef.current) {
        return {
          ok: false,
          error: { code: "TRANSACTION_ABORTED", message: "Import aborted." },
        };
      }

      if (!committed.ok) {
        if (committed.error.code === "REVISION_CONFLICT") {
          await loadFromAdapter(adapter);
          setErrorNotice(
            "Data changed in another tab — preview refreshed. Review and confirm again.",
          );
        } else {
          setErrorNotice(committed.error.message);
        }
        return { ok: false, error: committed.error };
      }

      loadSeqRef.current += 1;
      const nextGraph = committed.value.snapshot.payload;
      unsavedStateRef.current = null;
      setUnsavedState(null);
      setPersistedGraph(nextGraph);
      effectiveGraphRef.current = nextGraph;
      revisionRef.current = committed.value.meta.revision;
      setRevision(committed.value.meta.revision);
      metaRef.current = committed.value.meta;
      setMeta(committed.value.meta);
      setBootError(null);
      setErrorNotice(null);

      const nextStatus = resolveLoadedBootStatus(nextGraph, adapter.persistence_mode);
      bootStatusRef.current = nextStatus;
      setBootStatus(nextStatus);

      writeDemoFlag(null);
      setDemoFlag(null);
      setIsDemoBannerDismissed(false);
      undoSnapshotRef.current = null;
      setLastExternalSyncSeq((prev) => prev + 1);
      setLastLocalDeletedIds((prev) => (prev.length === 0 ? prev : []));
      pruneForGraph(nextGraph);
      await refreshPreImportSummary(adapter);

      // Hydrate hash-verified media entries if present (missing/mismatched keep graph and show placeholder)
      let hydratedCount = 0;
      if (committed.value.snapshot.media !== undefined) {
        const hydrated = await hydrateImportedMedia(
          committed.value.snapshot,
          mediaStoreRef.current,
        );
        if (hydrated.ok) {
          hydratedCount = hydrated.value.imported_ids.length;
        }
      } else if (nextGraph.floor_plans.length > 0) {
        const mediaRes = await importMediaOnlyFromBackupJson(
          rawJson,
          nextGraph.floor_plans,
          mediaStoreRef.current,
        );
        if (mediaRes.ok) {
          hydratedCount = mediaRes.value.imported_count;
        }
      }
      if (mountedRef.current && hydratedCount > 0) {
        bumpMediaRevision();
      }
      if (mountedRef.current) {
        void sweepOrphanedMedia();
      }

      const promotions: RefinementPromotionAction[] = committed.value.pre_import_backup_saved
        ? [{ label: "Restore Previous Data", kind: "restore_pre_import" }]
        : [];
      const notice: RefinementState = {
        id: nextRefinementId(),
        summary: "Backup imported",
        targetEntityId: null,
        targetEntityType: null,
        showDatePresets: false,
        showNoteAction: false,
        canUndo: false,
        undoLabel: null,
        promotions,
      };
      refinementRef.current = notice;
      setRefinement(notice);

      return { ok: true, preImportBackupSaved: committed.value.pre_import_backup_saved };
    },
    [
      bumpMediaRevision,
      loadFromAdapter,
      nextRefinementId,
      pruneForGraph,
      refreshPreImportSummary,
      sweepOrphanedMedia,
    ],
  );

  const importMediaOnlyJson = useCallback(
    async (
      rawJson: string,
    ): Promise<
      | {
          readonly ok: true;
          readonly importedCount: number;
          readonly skippedUnmatchedCount: number;
          readonly skippedInvalidHashCount: number;
        }
      | { readonly ok: false; readonly message: string }
    > => {
      // Storage-only operation: never mutates the graph or produces a sync write (spec §7.3)
      const result = await importMediaOnlyFromBackupJson(
        rawJson,
        effectiveGraphRef.current.floor_plans,
        mediaStoreRef.current,
      );
      if (!mountedRef.current) {
        return { ok: false, message: "Import aborted." };
      }
      if (!result.ok) {
        return { ok: false, message: result.error.message };
      }
      if (result.value.imported_count > 0) {
        bumpMediaRevision();
      }
      const imported = result.value.imported_count;
      const skipped =
        result.value.skipped_unmatched_count + result.value.skipped_invalid_hash_count;
      const notice: RefinementState = {
        id: nextRefinementId(),
        summary:
          skipped > 0
            ? `Imported ${imported} floor ${imported === 1 ? "image" : "images"} (${skipped} skipped)`
            : `Imported ${imported} floor ${imported === 1 ? "image" : "images"}`,
        targetEntityId: null,
        targetEntityType: null,
        showDatePresets: false,
        showNoteAction: false,
        canUndo: false,
        undoLabel: null,
        promotions: [],
      };
      refinementRef.current = notice;
      setRefinement(notice);
      return {
        ok: true,
        importedCount: result.value.imported_count,
        skippedUnmatchedCount: result.value.skipped_unmatched_count,
        skippedInvalidHashCount: result.value.skipped_invalid_hash_count,
      };
    },
    [bumpMediaRevision, nextRefinementId],
  );

  const confirmRestorePreImportBackup = useCallback(async (): Promise<boolean> => {
    if (databaseVersionChangedRef.current) {
      setErrorNotice(DATABASE_VERSION_CHANGE_MESSAGE);
      return false;
    }

    if (bootStatusRef.current === "recovery_unsupported") {
      setErrorNotice(UNSUPPORTED_SCHEMA_WRITE_MESSAGE);
      return false;
    }

    setPendingDialog((prev) => (prev?.kind === "rollback" ? null : prev));
    const adapter = activeStorageRef.current;
    const restored = await adapter.restorePreImportBackup({
      expected_revision: revisionRef.current,
      now: clockRef.current(),
    });

    if (!mountedRef.current) {
      return false;
    }

    if (!restored.ok) {
      if (restored.error.code === "REVISION_CONFLICT") {
        await loadFromAdapter(adapter);
        setErrorNotice(REVISION_CONFLICT_MESSAGE);
      } else {
        setErrorNotice(restored.error.message);
      }
      return false;
    }

    loadSeqRef.current += 1;
    const nextGraph = restored.value.snapshot.payload;
    unsavedStateRef.current = null;
    setUnsavedState(null);
    setPersistedGraph(nextGraph);
    effectiveGraphRef.current = nextGraph;
    revisionRef.current = restored.value.meta.revision;
    setRevision(restored.value.meta.revision);
    metaRef.current = restored.value.meta;
    setMeta(restored.value.meta);
    setBootError(null);
    setErrorNotice(null);
    undoSnapshotRef.current = null;

    const nextStatus = resolveLoadedBootStatus(nextGraph, adapter.persistence_mode);
    bootStatusRef.current = nextStatus;
    setBootStatus(nextStatus);

    setLastExternalSyncSeq((prev) => prev + 1);
    setLastLocalDeletedIds((prev) => (prev.length === 0 ? prev : []));
    pruneForGraph(nextGraph);
    await refreshPreImportSummary(adapter);
    if (mountedRef.current) {
      bumpMediaRevision();
      void sweepOrphanedMedia();
    }

    const notice: RefinementState = {
      id: nextRefinementId(),
      summary:
        restored.value.restored_from_kind === "pre_import_backup"
          ? "Previous data restored"
          : "Imported backup re-applied",
      targetEntityId: null,
      targetEntityType: null,
      showDatePresets: false,
      showNoteAction: false,
      canUndo: false,
      undoLabel: null,
      promotions: [],
    };
    refinementRef.current = notice;
    setRefinement(notice);
    return true;
  }, [
    bumpMediaRevision,
    loadFromAdapter,
    nextRefinementId,
    pruneForGraph,
    refreshPreImportSummary,
    sweepOrphanedMedia,
  ]);

  const requestRestorePreImportBackup = useCallback(
    async (options?: { readonly forceConfirm?: boolean }): Promise<boolean> => {
      if (databaseVersionChangedRef.current) {
        setErrorNotice(DATABASE_VERSION_CHANGE_MESSAGE);
        return false;
      }

      if (bootStatusRef.current === "recovery_unsupported") {
        setErrorNotice(UNSUPPORTED_SCHEMA_WRITE_MESSAGE);
        return false;
      }

      const summary =
        preImportBackupRef.current ?? (await refreshPreImportSummary(activeStorageRef.current));
      if (summary === null) {
        return false;
      }

      if (
        options?.forceConfirm === true ||
        (summary.kind === "pre_import_backup" && metaRef.current.unexported_change_count > 0)
      ) {
        setPendingDialog({
          kind: "rollback",
          unexportedChangeCount: metaRef.current.unexported_change_count,
        });
        return false;
      }

      return confirmRestorePreImportBackup();
    },
    [confirmRestorePreImportBackup, refreshPreImportSummary],
  );

  const confirmClearLocalData = useCallback(async (): Promise<boolean> => {
    if (databaseVersionChangedRef.current) {
      setErrorNotice(DATABASE_VERSION_CHANGE_MESSAGE);
      return false;
    }

    if (bootStatusRef.current === "recovery_unsupported") {
      setErrorNotice(UNSUPPORTED_SCHEMA_WRITE_MESSAGE);
      return false;
    }

    setPendingDialog((prev) => (prev?.kind === "clear_all" ? null : prev));
    const adapter = activeStorageRef.current;
    const isRecoveryClear =
      bootStatusRef.current === "recovery_corrupt" ||
      bootStatusRef.current === "recovery_migration_failed";

    const cleared = isRecoveryClear
      ? await adapter.clear()
      : await adapter.clear({ expected_revision: revisionRef.current });

    if (!mountedRef.current) {
      return false;
    }

    if (!cleared.ok) {
      if (cleared.error.code === "REVISION_CONFLICT") {
        await loadFromAdapter(adapter);
        setErrorNotice(REVISION_CONFLICT_MESSAGE);
      } else {
        setErrorNotice(cleared.error.message);
      }
      return false;
    }

    loadSeqRef.current += 1;
    unsavedStateRef.current = null;
    setUnsavedState(null);
    undoSnapshotRef.current = null;
    refinementRef.current = null;
    setRefinement(null);
    setErrorNotice(null);
    writeDemoFlag(null);
    setDemoFlag(null);
    setIsDemoBannerDismissed(false);
    clearReminderLedger();
    setReminderLedger({
      date: todayRef.current,
      notified_keys: [],
      banner_dismissed: false,
    });

    await loadFromAdapter(adapter);
    return true;
  }, [loadFromAdapter]);

  const requestClearLocalData = useCallback(() => {
    setPendingDialog({
      kind: "clear_all",
      unexportedChangeCount: metaRef.current.unexported_change_count,
      isUnmodifiedDemo,
    });
  }, [isUnmodifiedDemo]);

  const clearSampleData = useCallback(async (): Promise<boolean> => {
    if (isUnmodifiedDemo) {
      return confirmClearLocalData();
    }
    setPendingDialog({
      kind: "clear_all",
      unexportedChangeCount: metaRef.current.unexported_change_count,
      isUnmodifiedDemo: false,
    });
    return false;
  }, [confirmClearLocalData, isUnmodifiedDemo]);

  // QUOTA_EXCEEDED Dirty-State Recovery Actions
  const retrySaveUnsaved = useCallback(async (): Promise<boolean> => {
    const dirty = unsavedStateRef.current;
    if (dirty === null) {
      return false;
    }
    if (databaseVersionChangedRef.current) {
      setErrorNotice(DATABASE_VERSION_CHANGE_MESSAGE);
      return false;
    }

    const now = clockRef.current();
    const adapter = activeStorageRef.current;
    const saved = await adapter.save(createSnapshotEnvelope(dirty.graph, now), {
      expected_revision: revisionRef.current,
      now,
    });

    if (!mountedRef.current) {
      return false;
    }

    if (!saved.ok) {
      if (saved.error.code === "REVISION_CONFLICT") {
        const nextUnsaved: UnsavedState = {
          ...dirty,
          pendingRemoteRevision: saved.error.actual_revision ?? dirty.pendingRemoteRevision,
        };
        unsavedStateRef.current = nextUnsaved;
        setUnsavedState(nextUnsaved);
        setErrorNotice(getUnsavedStateCopy(nextUnsaved.reason).conflictBannerMessage);
      } else if (
        saved.error.code === "QUOTA_EXCEEDED" ||
        saved.error.code === "STORAGE_UNAVAILABLE" ||
        saved.error.code === "STORAGE_TIMEOUT"
      ) {
        const nextUnsaved: UnsavedState = {
          ...dirty,
          reason: saved.error.code,
        };
        unsavedStateRef.current = nextUnsaved;
        setUnsavedState(nextUnsaved);
        setErrorNotice(getUnsavedStateCopy(saved.error.code).bannerMessage);
      } else {
        setErrorNotice(saved.error.message);
      }
      return false;
    }

    loadSeqRef.current += 1;
    unsavedStateRef.current = null;
    setUnsavedState(null);
    setPersistedGraph(dirty.graph);
    effectiveGraphRef.current = dirty.graph;
    revisionRef.current = saved.value.revision;
    setRevision(saved.value.revision);
    metaRef.current = saved.value.meta;
    setMeta(saved.value.meta);
    setLocalEditSeq((prev) => prev + 1);
    setErrorNotice(null);

    const nextStatus = resolveLoadedBootStatus(dirty.graph, adapter.persistence_mode);
    bootStatusRef.current = nextStatus;
    setBootStatus(nextStatus);

    const notice: RefinementState = {
      id: nextRefinementId(),
      summary: "Saved locally",
      targetEntityId: null,
      targetEntityType: null,
      showDatePresets: false,
      showNoteAction: false,
      canUndo: false,
      undoLabel: null,
      promotions: [],
    };
    refinementRef.current = notice;
    setRefinement(notice);
    return true;
  }, [nextRefinementId]);

  const requestDiscardUnsaved = useCallback(() => {
    setPendingDialog({ kind: "discard_unsaved" });
  }, []);

  const confirmDiscardUnsaved = useCallback(async (): Promise<boolean> => {
    setPendingDialog((prev) => (prev?.kind === "discard_unsaved" ? null : prev));
    unsavedStateRef.current = null;
    setUnsavedState(null);
    undoSnapshotRef.current = null;
    setErrorNotice(null);
    await loadFromAdapter(activeStorageRef.current);
    return true;
  }, [loadFromAdapter]);

  const reloadFromStorage = useCallback(
    async (options?: {
      readonly metadataOnly?: boolean;
      readonly clearDemoFlag?: boolean;
      readonly isExternalSync?: boolean;
      readonly suppressExternalSyncToast?: boolean;
    }): Promise<void> => {
      if (options?.metadataOnly === true) {
        const adapter = activeStorageRef.current;
        const metaRes = await adapter.getMetadata();
        if (!mountedRef.current) {
          return;
        }
        if (metaRes.ok && metaRes.value.revision >= metaRef.current.revision) {
          metaRef.current = metaRes.value;
          setMeta(metaRes.value);
        }
        await refreshPreImportSummary(adapter);
        return;
      }

      if (options?.clearDemoFlag === true) {
        writeDemoFlag(null);
        setDemoFlag(null);
        setIsDemoBannerDismissed(false);
      }
      await loadFromAdapter(activeStorageRef.current, {
        ...(options?.clearDemoFlag === true ? { clearDemoFlag: true } : {}),
        ...(options?.isExternalSync === true ? { isExternalSync: true } : {}),
        ...(options?.suppressExternalSyncToast === true ? { suppressExternalSyncToast: true } : {}),
      });
    },
    [loadFromAdapter, refreshPreImportSummary],
  );

  return {
    loadSampleHousehold,
    downloadUnsavedBackup,
    estimateBackupMediaExport,
    exportBackupJson,
    exportRawRecoveryJson,
    dismissBackupNudge,
    previewImportJson,
    commitImportJson,
    importMediaOnlyJson,
    confirmRestorePreImportBackup,
    requestRestorePreImportBackup,
    confirmClearLocalData,
    requestClearLocalData,
    clearSampleData,
    retrySaveUnsaved,
    requestDiscardUnsaved,
    confirmDiscardUnsaved,
    reloadFromStorage,
  };
}

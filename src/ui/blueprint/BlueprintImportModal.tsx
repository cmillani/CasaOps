import type React from "react";
import { useCallback, useEffect, useId, useMemo, useRef, useState } from "react";
import {
  type BlueprintImportChoices,
  type BlueprintImportDiagnostic,
  type BlueprintImportDocument,
  type BlueprintImportFloorChoice,
  type CasaOpsGraph,
  compareIds,
  compareStringsDeterministic,
  type EntityId,
  type FloorPlan,
  isErr,
  type PlannedBlueprintImport,
  planBlueprintImport,
  type RoomBindingChoice,
  type UmbrellaSpaceChoice,
  validateBlueprintImport,
} from "../../domain";
import styles from "./BlueprintImportModal.module.css";
import {
  createDefaultPdfRasterizer,
  type LoadedPlanImage,
  loadPlanImageFile,
  MAX_PDF_RASTER_LONGEST_SIDE,
  MAX_PLAN_FILE_BYTES,
  type PdfDocumentHandle,
  type PdfRasterizer,
} from "./planMediaLoader";

export type BlueprintImportModalMode =
  | {
      readonly kind: "add_floor";
      readonly defaultOrder: number;
      readonly initialPdfSession?: { readonly file: File; readonly nextPage: number };
    }
  | { readonly kind: "replace_image"; readonly floor: FloorPlan }
  | { readonly kind: "apply_detection"; readonly floor: FloorPlan };

export interface BlueprintImportModalProps {
  readonly open: boolean;
  readonly mode: BlueprintImportModalMode;
  readonly graph: CasaOpsGraph;
  readonly pdfRasterizer?: PdfRasterizer;
  readonly onClose: () => void;
  readonly onCommitAddFloor: (result: {
    readonly loadedImage: LoadedPlanImage;
    readonly label: string;
    readonly order: number;
    readonly umbrellaSpace: UmbrellaSpaceChoice;
    readonly importPlan: PlannedBlueprintImport | null;
    readonly pdfNextPage?: { readonly file: File; readonly nextPage: number };
  }) => void;
  readonly onCommitReplaceImage: (
    floorId: EntityId,
    loadedImage: LoadedPlanImage,
    isSameHash: boolean,
  ) => void;
  readonly onCommitApplyDetection: (importPlan: PlannedBlueprintImport) => void;
}

function isPdfFile(file: File): boolean {
  return file.type === "application/pdf" || file.name.toLowerCase().endsWith(".pdf");
}

function encodeRoomChoiceValue(choice: RoomBindingChoice): string {
  if (choice.mode === "bind_existing") return `bind:${choice.space_id}`;
  if (choice.mode === "create_space") return "create";
  return "unbound";
}

function encodeUmbrellaValue(choice: UmbrellaSpaceChoice): string {
  if (choice.mode === "bind_existing") return `bind:${choice.space_id}`;
  if (choice.mode === "create_space") return "create";
  return "none";
}

export function BlueprintImportModal({
  open,
  mode,
  graph,
  pdfRasterizer,
  onClose,
  onCommitAddFloor,
  onCommitReplaceImage,
  onCommitApplyDetection,
}: BlueprintImportModalProps): React.JSX.Element | null {
  const planFileInputId = useId();
  const detectionFileInputId = useId();
  const floorLabelInputId = useId();
  const floorOrderInputId = useId();
  const umbrellaSelectId = useId();
  const umbrellaCreateTitleId = useId();

  const [floorLabel, setFloorLabel] = useState("");
  const [floorOrder, setFloorOrder] = useState(0);
  const [umbrellaSpace, setUmbrellaSpace] = useState<UmbrellaSpaceChoice>({ mode: "none" });
  const [umbrellaCreateTitle, setUmbrellaCreateTitle] = useState("");

  const [loadedImage, setLoadedImage] = useState<LoadedPlanImage | null>(null);
  const [mediaError, setMediaError] = useState<string | null>(null);
  const [loadingMedia, setLoadingMedia] = useState(false);

  // PDF picker state
  const pdfHandleRef = useRef<PdfDocumentHandle | null>(null);
  const [pdfFile, setPdfFile] = useState<File | null>(null);
  const [pdfPageCount, setPdfPageCount] = useState(0);
  const [pdfSelectedPage, setPdfSelectedPage] = useState(1);
  const [pdfThumbnails, setPdfThumbnails] = useState<Readonly<Record<number, string>>>({});

  // Detection document & manual room overrides
  const [detectionDoc, setDetectionDoc] = useState<BlueprintImportDocument | null>(null);
  const [detectionErrors, setDetectionErrors] = useState<readonly BlueprintImportDiagnostic[]>([]);
  const [detectionWarnings, setDetectionWarnings] = useState<readonly BlueprintImportDiagnostic[]>(
    [],
  );
  const [roomChoicesByFloor, setRoomChoicesByFloor] = useState<
    Readonly<Record<string, Readonly<Record<string, RoomBindingChoice>>>>
  >({});

  const disposePdfHandle = useCallback(() => {
    if (pdfHandleRef.current !== null) {
      pdfHandleRef.current.dispose();
      pdfHandleRef.current = null;
    }
  }, []);

  const selectPdfPage = useCallback(async (handle: PdfDocumentHandle, pageNumber: number) => {
    setPdfSelectedPage(pageNumber);
    setLoadingMedia(true);
    setMediaError(null);
    try {
      const rendered = await handle.renderPage(pageNumber, MAX_PDF_RASTER_LONGEST_SIDE);
      setLoadedImage(rendered);
    } catch {
      setLoadedImage(null);
      setMediaError("Could not render the selected PDF page.");
    } finally {
      setLoadingMedia(false);
    }
  }, []);

  const openPdfFile = useCallback(
    async (file: File, initialPage: number) => {
      if (file.size > MAX_PLAN_FILE_BYTES) {
        setMediaError("Plan file exceeds the 15 MB limit. Choose a smaller image or PDF.");
        return;
      }

      disposePdfHandle();
      setLoadingMedia(true);
      setMediaError(null);
      setPdfFile(file);
      setPdfThumbnails({});

      try {
        const rasterizer = pdfRasterizer ?? createDefaultPdfRasterizer();
        const handle = await rasterizer.openPdf(file);
        pdfHandleRef.current = handle;
        setPdfPageCount(handle.pageCount);
        const clampedPage = Math.max(1, Math.min(initialPage, handle.pageCount));
        await selectPdfPage(handle, clampedPage);

        // Render thumbnails best-effort
        const thumbs: Record<number, string> = {};
        for (let p = 1; p <= handle.pageCount; p += 1) {
          try {
            thumbs[p] = await handle.renderThumbnail(p, 160);
          } catch {
            // Skip thumbnail error
          }
        }
        setPdfThumbnails(thumbs);
      } catch {
        setMediaError("Could not open this PDF file.");
        setPdfFile(null);
        setPdfPageCount(0);
        setLoadingMedia(false);
      }
    },
    [disposePdfHandle, pdfRasterizer, selectPdfPage],
  );

  // Reset state whenever modal opens or mode changes
  useEffect(() => {
    if (!open) {
      disposePdfHandle();
      return;
    }

    setLoadedImage(null);
    setMediaError(null);
    setLoadingMedia(false);
    setPdfFile(null);
    setPdfPageCount(0);
    setPdfSelectedPage(1);
    setPdfThumbnails({});
    setDetectionDoc(null);
    setDetectionErrors([]);
    setDetectionWarnings([]);
    setRoomChoicesByFloor({});

    if (mode.kind === "add_floor") {
      const defaultLabel = `Floor ${mode.defaultOrder + 1}`;
      setFloorLabel(defaultLabel);
      setFloorOrder(mode.defaultOrder);
      setUmbrellaSpace({ mode: "none" });
      setUmbrellaCreateTitle(defaultLabel);
      if (mode.initialPdfSession !== undefined) {
        void openPdfFile(mode.initialPdfSession.file, mode.initialPdfSession.nextPage);
      }
    } else {
      setFloorLabel(mode.floor.label);
      setFloorOrder(mode.floor.order);
      setUmbrellaSpace(
        mode.floor.space_id !== undefined
          ? { mode: "bind_existing", space_id: mode.floor.space_id }
          : { mode: "none" },
      );
      setUmbrellaCreateTitle(mode.floor.label);
    }

    return () => {
      disposePdfHandle();
    };
  }, [open, mode, disposePdfHandle, openPdfFile]);

  const sortedSpaces = useMemo(() => {
    const list = Object.values(graph.spaces);
    list.sort((a, b) => {
      const cmp = compareStringsDeterministic(a.title.toLowerCase(), b.title.toLowerCase());
      return cmp !== 0 ? cmp : compareIds(a.id, b.id);
    });
    return list;
  }, [graph.spaces]);

  // Live re-plan on every preview choice (AC-4)
  const importPlan: PlannedBlueprintImport | null = useMemo(() => {
    if (detectionDoc === null) return null;

    const floorChoices: Record<string, BlueprintImportFloorChoice> = {};
    const firstFloor = detectionDoc.floors[0];

    for (const floorDoc of detectionDoc.floors) {
      const isPrimary = firstFloor !== undefined && floorDoc.key === firstFloor.key;
      const roomOverrides = roomChoicesByFloor[floorDoc.key];
      const baseChoice: BlueprintImportFloorChoice = {
        floor_key: floorDoc.key,
        ...(isPrimary && mode.kind === "add_floor"
          ? {
              label: floorLabel.trim() || floorDoc.label,
              order: floorOrder,
              umbrella_space: umbrellaSpace,
              ...(loadedImage !== null ? { media: loadedImage.media } : {}),
            }
          : {}),
        ...(roomOverrides !== undefined ? { room_choices: roomOverrides } : {}),
      };
      floorChoices[floorDoc.key] = baseChoice;
    }

    const choices: BlueprintImportChoices = {
      ...(mode.kind === "apply_detection" ? { floorId: mode.floor.id } : {}),
      floors: floorChoices,
    };

    return planBlueprintImport(graph, detectionDoc, choices);
  }, [
    detectionDoc,
    roomChoicesByFloor,
    mode,
    floorLabel,
    floorOrder,
    umbrellaSpace,
    loadedImage,
    graph,
  ]);

  if (!open) {
    return null;
  }

  const handlePlanFileChange = async (event: React.ChangeEvent<HTMLInputElement>) => {
    const file = event.target.files?.[0];
    if (file === undefined) return;

    if (isPdfFile(file)) {
      await openPdfFile(file, 1);
      return;
    }

    disposePdfHandle();
    setPdfFile(null);
    setPdfPageCount(0);
    setLoadingMedia(true);
    setMediaError(null);
    const result = await loadPlanImageFile(file);
    setLoadingMedia(false);
    if (isErr(result)) {
      setLoadedImage(null);
      setMediaError(result.error.message);
      return;
    }
    setLoadedImage(result.value);
  };

  const handleDetectionFileChange = async (event: React.ChangeEvent<HTMLInputElement>) => {
    const file = event.target.files?.[0];
    if (file === undefined) return;

    setDetectionErrors([]);
    setDetectionWarnings([]);

    let text: string;
    try {
      text = typeof file.text === "function" ? await file.text() : await new Response(file).text();
    } catch {
      setDetectionDoc(null);
      setDetectionErrors([
        {
          code: "INVALID_BLUEPRINT_IMPORT",
          severity: "error",
          path: "$",
          message: "Could not read detection JSON file.",
        },
      ]);
      return;
    }

    let parsed: unknown;
    try {
      parsed = JSON.parse(text);
    } catch {
      setDetectionDoc(null);
      setDetectionErrors([
        {
          code: "INVALID_BLUEPRINT_IMPORT",
          severity: "error",
          path: "$",
          message: "Detection file is not valid JSON.",
        },
      ]);
      return;
    }

    const validated = validateBlueprintImport(parsed);
    if (isErr(validated)) {
      setDetectionDoc(null);
      setDetectionErrors(validated.error);
      return;
    }

    setDetectionDoc(validated.value.document);
    setDetectionWarnings(validated.value.warnings);
    setRoomChoicesByFloor({});
    if (mode.kind === "add_floor") {
      const firstFloorLabel = validated.value.document.floors[0]?.label;
      if (firstFloorLabel !== undefined && firstFloorLabel.trim().length > 0) {
        setFloorLabel(firstFloorLabel);
      }
    }
  };

  const handleRoomBindingChange = (
    floorKey: string,
    roomKey: string,
    roomLabel: string,
    encoded: string,
  ) => {
    let nextChoice: RoomBindingChoice;
    if (encoded === "unbound") {
      nextChoice = { mode: "unbound" };
    } else if (encoded === "create") {
      nextChoice = { mode: "create_space", title: roomLabel };
    } else if (encoded.startsWith("bind:")) {
      nextChoice = { mode: "bind_existing", space_id: encoded.slice("bind:".length) };
    } else {
      nextChoice = { mode: "unbound" };
    }

    setRoomChoicesByFloor((prev) => ({
      ...prev,
      [floorKey]: {
        ...(prev[floorKey] ?? {}),
        [roomKey]: nextChoice,
      },
    }));
  };

  const handleUmbrellaSelectChange = (encoded: string) => {
    if (encoded === "none") {
      setUmbrellaSpace({ mode: "none" });
    } else if (encoded === "create") {
      const title = umbrellaCreateTitle.trim() || floorLabel.trim() || "Floor";
      setUmbrellaCreateTitle(title);
      setUmbrellaSpace({ mode: "create_space", title });
    } else if (encoded.startsWith("bind:")) {
      setUmbrellaSpace({ mode: "bind_existing", space_id: encoded.slice("bind:".length) });
    }
  };

  const isSameHash =
    mode.kind === "replace_image" &&
    loadedImage !== null &&
    loadedImage.media.sha256 === mode.floor.media.sha256;

  const canCommitAddFloor =
    loadedImage !== null &&
    !loadingMedia &&
    floorLabel.trim().length > 0 &&
    detectionErrors.length === 0 &&
    (importPlan === null || importPlan.can_commit);

  const canCommitReplace = loadedImage !== null && !loadingMedia;

  const canCommitApply =
    importPlan !== null && detectionErrors.length === 0 && importPlan.can_commit;

  const modalHeading =
    mode.kind === "add_floor"
      ? "Add floor"
      : mode.kind === "replace_image"
        ? `Replace plan image — ${mode.floor.label}`
        : `Apply detection file — ${mode.floor.label}`;

  return (
    <div className={styles.modalBackdrop} role="presentation">
      <div
        className={styles.modalCard}
        role="dialog"
        aria-modal="true"
        aria-labelledby="blueprint-import-modal-title"
      >
        <div className={styles.headerRow}>
          <h2 id="blueprint-import-modal-title" className={styles.modalTitle}>
            {modalHeading}
          </h2>
          <button type="button" className={styles.secondaryBtn} onClick={onClose}>
            Close
          </button>
        </div>

        {mode.kind === "replace_image" && (
          <p className={styles.infoBanner}>
            Regions are kept. If the new plan&apos;s proportions differ, all regions will need
            review.
          </p>
        )}

        {(mode.kind === "add_floor" || mode.kind === "replace_image") && (
          <div className={styles.fieldGroup}>
            <label htmlFor={planFileInputId} className={styles.fieldLabel}>
              Plan image or PDF (max 15 MB)
            </label>
            <input
              id={planFileInputId}
              type="file"
              accept="image/png,image/jpeg,image/webp,application/pdf"
              className={styles.fileInput}
              onChange={(event) => {
                void handlePlanFileChange(event);
              }}
            />
          </div>
        )}

        {mediaError !== null && (
          <div className={styles.errorList} role="alert">
            <span>{mediaError}</span>
          </div>
        )}

        {pdfPageCount > 1 && pdfHandleRef.current !== null && (
          <div className={styles.section}>
            <h3 className={styles.sectionTitle}>Choose PDF page</h3>
            <div className={styles.pdfPageGrid}>
              {Array.from({ length: pdfPageCount }, (_, idx) => idx + 1).map((pageNum) => {
                const thumb = pdfThumbnails[pageNum];
                return (
                  <button
                    key={pageNum}
                    type="button"
                    className={`${styles.pdfPageBtn}${pdfSelectedPage === pageNum ? ` ${styles.pdfPageBtnActive}` : ""}`}
                    onClick={() => {
                      const handle = pdfHandleRef.current;
                      if (handle !== null) {
                        void selectPdfPage(handle, pageNum);
                      }
                    }}
                  >
                    {thumb !== undefined && thumb.length > 0 && (
                      <img
                        src={thumb}
                        alt={`Page ${pageNum} preview`}
                        className={styles.pdfThumb}
                      />
                    )}
                    <span>Page {pageNum}</span>
                  </button>
                );
              })}
            </div>
          </div>
        )}

        {isSameHash && (
          <p className={styles.readyBanner}>
            Same image detected — image storage will be restored without flagging regions for
            review.
          </p>
        )}

        {mode.kind === "add_floor" && (
          <div className={styles.section}>
            <h3 className={styles.sectionTitle}>Floor setup</h3>
            <div className={styles.gridRow}>
              <div className={styles.fieldGroup}>
                <label htmlFor={floorLabelInputId} className={styles.fieldLabel}>
                  Floor label
                </label>
                <input
                  id={floorLabelInputId}
                  type="text"
                  className={styles.textInput}
                  value={floorLabel}
                  onChange={(event) => setFloorLabel(event.target.value)}
                />
              </div>
              <div className={styles.fieldGroup}>
                <label htmlFor={floorOrderInputId} className={styles.fieldLabel}>
                  Order
                </label>
                <input
                  id={floorOrderInputId}
                  type="number"
                  className={styles.textInput}
                  value={floorOrder}
                  onChange={(event) => {
                    const parsed = Number.parseInt(event.target.value, 10);
                    setFloorOrder(Number.isNaN(parsed) ? 0 : parsed);
                  }}
                />
              </div>
            </div>

            <div className={styles.fieldGroup}>
              <label htmlFor={umbrellaSelectId} className={styles.fieldLabel}>
                Umbrella Space (optional)
              </label>
              <select
                id={umbrellaSelectId}
                className={styles.selectInput}
                value={encodeUmbrellaValue(umbrellaSpace)}
                onChange={(event) => handleUmbrellaSelectChange(event.target.value)}
              >
                <option value="none">None</option>
                <option value="create">Create Space…</option>
                {sortedSpaces.map((space) => (
                  <option key={space.id} value={`bind:${space.id}`}>
                    Bind existing: {space.title}
                  </option>
                ))}
              </select>
            </div>

            {umbrellaSpace.mode === "create_space" && (
              <div className={styles.fieldGroup}>
                <label htmlFor={umbrellaCreateTitleId} className={styles.fieldLabel}>
                  New umbrella Space title
                </label>
                <input
                  id={umbrellaCreateTitleId}
                  type="text"
                  className={styles.textInput}
                  value={umbrellaCreateTitle}
                  onChange={(event) => {
                    setUmbrellaCreateTitle(event.target.value);
                    setUmbrellaSpace({ mode: "create_space", title: event.target.value });
                  }}
                />
              </div>
            )}
          </div>
        )}

        {(mode.kind === "add_floor" || mode.kind === "apply_detection") && (
          <div className={styles.section}>
            <div className={styles.fieldGroup}>
              <label htmlFor={detectionFileInputId} className={styles.fieldLabel}>
                {mode.kind === "add_floor"
                  ? "Detection file (optional JSON)"
                  : "Detection file (JSON)"}
              </label>
              <input
                id={detectionFileInputId}
                type="file"
                accept="application/json,.json"
                className={styles.fileInput}
                onChange={(event) => {
                  void handleDetectionFileChange(event);
                }}
              />
            </div>

            {detectionErrors.length > 0 && (
              <div className={styles.errorList} role="alert">
                {detectionErrors.map((issue, idx) => (
                  <span key={`${issue.path}-${idx}`}>
                    {issue.path}: {issue.message}
                  </span>
                ))}
              </div>
            )}

            {detectionWarnings.length > 0 && (
              <div className={styles.infoBanner}>
                {detectionWarnings.map((warn, idx) => (
                  <div key={`${warn.path}-${idx}`}>{warn.message}</div>
                ))}
              </div>
            )}

            {importPlan !== null && (
              <>
                <p className={styles.summaryLine}>
                  {importPlan.summary.rooms} rooms · {importPlan.summary.rooms_need_review} need
                  review · {importPlan.summary.components} components ·{" "}
                  {importPlan.summary.components_need_space} need a room
                </p>

                {importPlan.blocking_errors.length > 0 && (
                  <div className={styles.errorList} role="alert">
                    {importPlan.blocking_errors.map((errMsg, idx) => (
                      <span key={`block-${idx}`}>{errMsg}</span>
                    ))}
                  </div>
                )}

                {importPlan.floors.map((plannedFloor) => (
                  <div key={plannedFloor.floor_key} className={styles.roomList}>
                    {plannedFloor.rooms.map((room) => (
                      <div key={room.key} className={styles.roomCard}>
                        <div className={styles.roomHeader}>
                          <span className={styles.roomLabel} title={room.label}>
                            {room.label}
                          </span>
                          <span className={styles.statusBadge}>
                            {room.status === "confirmed" ? "Confirmed" : "Suggested"}
                          </span>
                        </div>
                        {room.reason !== undefined && (
                          <p className={styles.reasonText}>{room.reason}</p>
                        )}
                        <div className={styles.fieldGroup}>
                          <label
                            htmlFor={`room-bind-${plannedFloor.floor_key}-${room.key}`}
                            className={styles.fieldLabel}
                          >
                            Binding for {room.label}
                          </label>
                          <select
                            id={`room-bind-${plannedFloor.floor_key}-${room.key}`}
                            className={styles.selectInput}
                            value={encodeRoomChoiceValue(room.binding)}
                            onChange={(event) =>
                              handleRoomBindingChange(
                                plannedFloor.floor_key,
                                room.key,
                                room.label,
                                event.target.value,
                              )
                            }
                          >
                            <option value="unbound">Leave unbound</option>
                            <option value="create">Create Space: {room.label}</option>
                            {sortedSpaces.map((space) => (
                              <option key={space.id} value={`bind:${space.id}`}>
                                Bind existing: {space.title}
                              </option>
                            ))}
                          </select>
                        </div>
                      </div>
                    ))}
                  </div>
                ))}

                {importPlan.mode === "reapply_floor" &&
                  importPlan.summary.unmatched_existing_region_ids.length > 0 && (
                    <div className={styles.section}>
                      <h3 className={styles.sectionTitle}>Not in this file</h3>
                      <ul className={styles.unmatchedList}>
                        {importPlan.summary.unmatched_existing_region_ids.map((regionId) => {
                          const existing = graph.regions.find((r) => r.id === regionId);
                          return <li key={regionId}>{existing?.label ?? regionId}</li>;
                        })}
                      </ul>
                    </div>
                  )}
              </>
            )}
          </div>
        )}

        <div className={styles.footerActions}>
          <button type="button" className={styles.secondaryBtn} onClick={onClose}>
            Cancel
          </button>

          {mode.kind === "add_floor" && (
            <button
              type="button"
              className={styles.primaryBtn}
              disabled={!canCommitAddFloor}
              onClick={() => {
                if (loadedImage === null) return;
                const nextPdf =
                  pdfFile !== null && pdfSelectedPage < pdfPageCount
                    ? { file: pdfFile, nextPage: pdfSelectedPage + 1 }
                    : undefined;
                onCommitAddFloor({
                  loadedImage,
                  label: floorLabel.trim(),
                  order: floorOrder,
                  umbrellaSpace,
                  importPlan,
                  ...(nextPdf !== undefined ? { pdfNextPage: nextPdf } : {}),
                });
              }}
            >
              {importPlan !== null ? "Import" : "Add floor"}
            </button>
          )}

          {mode.kind === "replace_image" && (
            <button
              type="button"
              className={styles.primaryBtn}
              disabled={!canCommitReplace}
              onClick={() => {
                if (loadedImage === null) return;
                onCommitReplaceImage(mode.floor.id, loadedImage, isSameHash);
              }}
            >
              Replace image
            </button>
          )}

          {mode.kind === "apply_detection" && (
            <button
              type="button"
              className={styles.primaryBtn}
              disabled={!canCommitApply}
              onClick={() => {
                if (importPlan === null) return;
                onCommitApplyDetection(importPlan);
              }}
            >
              Import
            </button>
          )}
        </div>
      </div>
    </div>
  );
}

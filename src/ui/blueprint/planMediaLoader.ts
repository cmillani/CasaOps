import pdfWorkerUrl from "pdfjs-dist/build/pdf.worker.min.mjs?url";
import {
  type EntityId,
  err,
  type MediaMimeType,
  type MediaRef,
  ok,
  type Result,
} from "../../domain";
import { sha256BytesHex } from "../../storage";

export const MAX_PLAN_FILE_BYTES = 15 * 1024 * 1024;
export const MAX_PDF_RASTER_LONGEST_SIDE = 4096;

export interface LoadedPlanImage {
  readonly blob: Blob;
  readonly media: MediaRef;
}

export interface PdfDocumentHandle {
  readonly pageCount: number;
  renderPage(pageNumber: number, maxLongestSidePx: number): Promise<LoadedPlanImage>;
  renderThumbnail(pageNumber: number, maxLongestSidePx?: number): Promise<string>;
  dispose(): void;
}

export interface PdfRasterizer {
  openPdf(file: File): Promise<PdfDocumentHandle>;
}

const SUPPORTED_MIME_TYPES: ReadonlySet<MediaMimeType> = new Set<MediaMimeType>([
  "image/png",
  "image/jpeg",
  "image/webp",
]);

function inferImageMimeType(file: File): MediaMimeType | null {
  if (SUPPORTED_MIME_TYPES.has(file.type as MediaMimeType)) {
    return file.type as MediaMimeType;
  }
  if (file.type === "") {
    const lower = file.name.toLowerCase();
    if (lower.endsWith(".png")) return "image/png";
    if (lower.endsWith(".jpg") || lower.endsWith(".jpeg")) return "image/jpeg";
    if (lower.endsWith(".webp")) return "image/webp";
  }
  return null;
}

function generateMediaId(): EntityId {
  if (typeof globalThis.crypto?.randomUUID === "function") {
    return `media_${globalThis.crypto.randomUUID().replace(/-/g, "")}`;
  }
  return `media_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 10)}`;
}

async function computeSha256Hex(buffer: ArrayBuffer): Promise<string> {
  return sha256BytesHex(new Uint8Array(buffer));
}

async function readBlobArrayBuffer(blob: Blob): Promise<ArrayBuffer> {
  if (typeof blob.arrayBuffer === "function") {
    return blob.arrayBuffer();
  }
  return new Response(blob).arrayBuffer();
}

async function decodeImageDimensions(
  blob: Blob,
): Promise<{ readonly width: number; readonly height: number }> {
  if (typeof globalThis.createImageBitmap === "function") {
    const bitmap = await globalThis.createImageBitmap(blob);
    try {
      const width = bitmap.width;
      const height = bitmap.height;
      if (width <= 0 || height <= 0) {
        throw new Error("Decoded image has non-positive dimensions.");
      }
      return { width, height };
    } finally {
      bitmap.close();
    }
  }

  const objectUrl = URL.createObjectURL(blob);
  try {
    return await new Promise<{ readonly width: number; readonly height: number }>(
      (resolve, reject) => {
        const img = new Image();
        img.onload = () => {
          if (img.naturalWidth <= 0 || img.naturalHeight <= 0) {
            reject(new Error("Decoded image has non-positive dimensions."));
            return;
          }
          resolve({ width: img.naturalWidth, height: img.naturalHeight });
        };
        img.onerror = () => {
          reject(new Error("Failed to decode image."));
        };
        img.src = objectUrl;
      },
    );
  } finally {
    URL.revokeObjectURL(objectUrl);
  }
}

export async function loadPlanImageFile(
  file: File,
  options?: { readonly nextId?: () => EntityId },
): Promise<
  Result<
    LoadedPlanImage,
    {
      readonly code: "FILE_TOO_LARGE" | "UNSUPPORTED_TYPE" | "DECODE_FAILED";
      readonly message: string;
    }
  >
> {
  if (file.size > MAX_PLAN_FILE_BYTES) {
    return err({
      code: "FILE_TOO_LARGE",
      message: "Plan file exceeds the 15 MB limit. Choose a smaller image or PDF.",
    });
  }

  const mime = inferImageMimeType(file);
  if (mime === null) {
    return err({
      code: "UNSUPPORTED_TYPE",
      message: "Unsupported file type. Upload a PNG, JPEG, or WebP image (or a PDF).",
    });
  }

  try {
    const [buffer, dimensions] = await Promise.all([
      readBlobArrayBuffer(file),
      decodeImageDimensions(file),
    ]);
    const sha256 = await computeSha256Hex(buffer);
    const id = options?.nextId ? options.nextId() : generateMediaId();
    const media: MediaRef = {
      id,
      sha256,
      mime,
      width: dimensions.width,
      height: dimensions.height,
      byte_size: file.size,
    };
    return ok({ blob: file, media });
  } catch {
    return err({
      code: "DECODE_FAILED",
      message: "Could not decode this image file. Try exporting it again as PNG or JPEG.",
    });
  }
}

function canvasToPngBlob(canvas: HTMLCanvasElement): Promise<Blob> {
  return new Promise<Blob>((resolve, reject) => {
    canvas.toBlob((blob) => {
      if (blob === null) {
        reject(new Error("Failed to rasterize PDF page to PNG."));
        return;
      }
      resolve(blob);
    }, "image/png");
  });
}

export function createDefaultPdfRasterizer(): PdfRasterizer {
  return {
    async openPdf(file: File): Promise<PdfDocumentHandle> {
      if (file.size > MAX_PLAN_FILE_BYTES) {
        throw new Error("PDF file exceeds the 15 MB limit.");
      }

      const pdfjs = await import("pdfjs-dist");
      pdfjs.GlobalWorkerOptions.workerSrc = pdfWorkerUrl;

      const bytes = new Uint8Array(await readBlobArrayBuffer(file));
      const loadingTask = pdfjs.getDocument({ data: bytes });
      const pdfDoc = await loadingTask.promise;

      return {
        pageCount: pdfDoc.numPages,
        async renderPage(pageNumber: number, maxLongestSidePx: number): Promise<LoadedPlanImage> {
          const clampedCap = Math.max(1, Math.min(maxLongestSidePx, MAX_PDF_RASTER_LONGEST_SIDE));
          const page = await pdfDoc.getPage(pageNumber);
          const baseViewport = page.getViewport({ scale: 1 });
          const baseLongest = Math.max(baseViewport.width, baseViewport.height, 1);
          // Render up to 2x crispness while strictly honoring <= clampedCap on longest side
          const scale = Math.min(2, clampedCap / baseLongest);
          const viewport = page.getViewport({ scale });

          const canvas = document.createElement("canvas");
          canvas.width = Math.max(1, Math.round(viewport.width));
          canvas.height = Math.max(1, Math.round(viewport.height));
          const ctx = canvas.getContext("2d");
          if (ctx === null) {
            throw new Error("Canvas 2D context is unavailable.");
          }

          await page.render({ canvas, canvasContext: ctx, viewport }).promise;
          const blob = await canvasToPngBlob(canvas);
          const buffer = await readBlobArrayBuffer(blob);
          const sha256 = await computeSha256Hex(buffer);

          return {
            blob,
            media: {
              id: generateMediaId(),
              sha256,
              mime: "image/png",
              width: canvas.width,
              height: canvas.height,
              byte_size: blob.size,
            },
          };
        },
        async renderThumbnail(pageNumber: number, maxLongestSidePx = 220): Promise<string> {
          const page = await pdfDoc.getPage(pageNumber);
          const baseViewport = page.getViewport({ scale: 1 });
          const baseLongest = Math.max(baseViewport.width, baseViewport.height, 1);
          const scale = Math.min(1, maxLongestSidePx / baseLongest);
          const viewport = page.getViewport({ scale });

          const canvas = document.createElement("canvas");
          canvas.width = Math.max(1, Math.round(viewport.width));
          canvas.height = Math.max(1, Math.round(viewport.height));
          const ctx = canvas.getContext("2d");
          if (ctx === null) {
            return "";
          }

          await page.render({ canvas, canvasContext: ctx, viewport }).promise;
          return canvas.toDataURL("image/png");
        },
        dispose(): void {
          void loadingTask.destroy();
        },
      };
    },
  };
}

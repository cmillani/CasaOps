import pdfWorkerUrl from "pdfjs-dist/build/pdf.worker.min.mjs?url";
import {
  type EntityId,
  err,
  type MediaMimeType,
  type MediaRef,
  ok,
  type Result,
} from "../../domain";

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

// Pure-TS SHA-256 fallback for environments where SubtleCrypto is unavailable
const SHA256_K = new Uint32Array([
  0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4, 0xab1c5ed5,
  0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3, 0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174,
  0xe49b69c1, 0xefbe4786, 0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da,
  0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7, 0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967,
  0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13, 0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85,
  0xa2bfe8a1, 0xa81a664b, 0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070,
  0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a, 0x5b9cca4f, 0x682e6ff3,
  0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208, 0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2,
]);

function rotr(value: number, bits: number): number {
  return (value >>> bits) | (value << (32 - bits));
}

function sha256FallbackHex(bytes: Uint8Array): string {
  const bitLen = bytes.length * 8;
  const paddedLen = Math.ceil((bytes.length + 9) / 64) * 64;
  const padded = new Uint8Array(paddedLen);
  padded.set(bytes);
  padded[bytes.length] = 0x80;
  const view = new DataView(padded.buffer);
  view.setUint32(paddedLen - 8, Math.floor(bitLen / 0x100000000), false);
  view.setUint32(paddedLen - 4, bitLen >>> 0, false);

  let h0 = 0x6a09e667;
  let h1 = 0xbb67ae85;
  let h2 = 0x3c6ef372;
  let h3 = 0xa54ff53a;
  let h4 = 0x510e527f;
  let h5 = 0x9b05688c;
  let h6 = 0x1f83d9ab;
  let h7 = 0x5be0cd19;

  const w = new Uint32Array(64);
  for (let offset = 0; offset < paddedLen; offset += 64) {
    for (let i = 0; i < 16; i += 1) {
      w[i] = view.getUint32(offset + i * 4, false);
    }
    for (let i = 16; i < 64; i += 1) {
      const w15 = w[i - 15] ?? 0;
      const w2 = w[i - 2] ?? 0;
      const s0 = rotr(w15, 7) ^ rotr(w15, 18) ^ (w15 >>> 3);
      const s1 = rotr(w2, 17) ^ rotr(w2, 19) ^ (w2 >>> 10);
      w[i] = ((w[i - 16] ?? 0) + s0 + (w[i - 7] ?? 0) + s1) >>> 0;
    }

    let a = h0;
    let b = h1;
    let c = h2;
    let d = h3;
    let e = h4;
    let f = h5;
    let g = h6;
    let h = h7;

    for (let i = 0; i < 64; i += 1) {
      const S1 = rotr(e, 6) ^ rotr(e, 11) ^ rotr(e, 25);
      const ch = (e & f) ^ (~e & g);
      const temp1 = (h + S1 + ch + (SHA256_K[i] ?? 0) + (w[i] ?? 0)) >>> 0;
      const S0 = rotr(a, 2) ^ rotr(a, 13) ^ rotr(a, 22);
      const maj = (a & b) ^ (a & c) ^ (b & c);
      const temp2 = (S0 + maj) >>> 0;

      h = g;
      g = f;
      f = e;
      e = (d + temp1) >>> 0;
      d = c;
      c = b;
      b = a;
      a = (temp1 + temp2) >>> 0;
    }

    h0 = (h0 + a) >>> 0;
    h1 = (h1 + b) >>> 0;
    h2 = (h2 + c) >>> 0;
    h3 = (h3 + d) >>> 0;
    h4 = (h4 + e) >>> 0;
    h5 = (h5 + f) >>> 0;
    h6 = (h6 + g) >>> 0;
    h7 = (h7 + h) >>> 0;
  }

  return [h0, h1, h2, h3, h4, h5, h6, h7].map((v) => v.toString(16).padStart(8, "0")).join("");
}

async function computeSha256Hex(buffer: ArrayBuffer): Promise<string> {
  if (typeof globalThis.crypto?.subtle?.digest === "function") {
    const digest = await globalThis.crypto.subtle.digest("SHA-256", buffer);
    return Array.from(new Uint8Array(digest))
      .map((byte) => byte.toString(16).padStart(2, "0"))
      .join("");
  }
  return sha256FallbackHex(new Uint8Array(buffer));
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

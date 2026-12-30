import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { isErr, isOk } from "../../domain";
import {
  createDefaultPdfRasterizer,
  loadPlanImageFile,
  MAX_PDF_RASTER_LONGEST_SIDE,
  MAX_PLAN_FILE_BYTES,
} from "./planMediaLoader";

const pdfjsMockState = vi.hoisted(() => ({
  getDocument: vi.fn(),
  workerSrc: "",
}));

vi.mock("pdfjs-dist", () => ({
  GlobalWorkerOptions: {
    get workerSrc() {
      return pdfjsMockState.workerSrc;
    },
    set workerSrc(value: string) {
      pdfjsMockState.workerSrc = value;
    },
  },
  getDocument: (...args: unknown[]) => pdfjsMockState.getDocument(...args),
}));

describe("planMediaLoader", () => {
  beforeEach(() => {
    pdfjsMockState.getDocument.mockReset();
    pdfjsMockState.workerSrc = "";
  });

  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  it("exposes spec constants for max file size and PDF raster longest side", () => {
    expect(MAX_PLAN_FILE_BYTES).toBe(15 * 1024 * 1024);
    expect(MAX_PDF_RASTER_LONGEST_SIDE).toBe(4096);
  });

  it("rejects files larger than 15 MB with FILE_TOO_LARGE", async () => {
    const oversized = new File(["x"], "huge-plan.png", { type: "image/png" });
    Object.defineProperty(oversized, "size", { value: MAX_PLAN_FILE_BYTES + 1 });

    const result = await loadPlanImageFile(oversized);
    expect(isErr(result)).toBe(true);
    if (isErr(result)) {
      expect(result.error.code).toBe("FILE_TOO_LARGE");
      expect(result.error.message).toContain("15 MB");
    }
  });

  it("rejects unsupported MIME types with UNSUPPORTED_TYPE", async () => {
    const badFile = new File(["<svg/>"], "plan.svg", { type: "image/svg+xml" });

    const result = await loadPlanImageFile(badFile);
    expect(isErr(result)).toBe(true);
    if (isErr(result)) {
      expect(result.error.code).toBe("UNSUPPORTED_TYPE");
    }
  });

  it("infers MIME type from filename extension when file.type is empty and rejects .pdf/unsupported", async () => {
    vi.stubGlobal(
      "createImageBitmap",
      vi.fn().mockImplementation(async () => ({ width: 800, height: 600, close: vi.fn() })),
    );

    const png = await loadPlanImageFile(new File([new Uint8Array([1])], "floor.PNG", { type: "" }));
    expect(isOk(png) && png.value.media.mime).toBe("image/png");

    const jpg = await loadPlanImageFile(new File([new Uint8Array([1])], "floor.jpg", { type: "" }));
    expect(isOk(jpg) && jpg.value.media.mime).toBe("image/jpeg");

    const jpeg = await loadPlanImageFile(
      new File([new Uint8Array([1])], "floor.JPEG", { type: "" }),
    );
    expect(isOk(jpeg) && jpeg.value.media.mime).toBe("image/jpeg");

    const webp = await loadPlanImageFile(
      new File([new Uint8Array([1])], "floor.webp", { type: "" }),
    );
    expect(isOk(webp) && webp.value.media.mime).toBe("image/webp");

    const pdf = await loadPlanImageFile(new File(["%PDF"], "floor.pdf", { type: "" }));
    expect(isErr(pdf) && pdf.error.code).toBe("UNSUPPORTED_TYPE");

    const unsupported = await loadPlanImageFile(new File(["bmp"], "floor.bmp", { type: "" }));
    expect(isErr(unsupported) && unsupported.error.code).toBe("UNSUPPORTED_TYPE");
  });

  it("decodes a valid PNG image, computes deterministic sha256, and returns LoadedPlanImage", async () => {
    const closeSpy = vi.fn();
    vi.stubGlobal(
      "createImageBitmap",
      vi.fn().mockResolvedValue({ width: 1600, height: 1200, close: closeSpy }),
    );

    const pngBytes = new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10, 1, 2, 3, 4]);
    const file = new File([pngBytes], "ground-floor.png", { type: "image/png" });

    const first = await loadPlanImageFile(file, { nextId: () => "media_01" });
    const second = await loadPlanImageFile(file, { nextId: () => "media_02" });

    expect(isOk(first)).toBe(true);
    expect(isOk(second)).toBe(true);
    if (isOk(first) && isOk(second)) {
      expect(first.value.media).toEqual({
        id: "media_01",
        sha256: second.value.media.sha256,
        mime: "image/png",
        width: 1600,
        height: 1200,
        byte_size: pngBytes.byteLength,
      });
      expect(first.value.media.sha256).toMatch(/^[0-9a-f]{64}$/);
      expect(first.value.blob).toBe(file);
    }
    expect(closeSpy).toHaveBeenCalledTimes(2);
  });

  it("computes NIST SHA-256 vectors via pure-TS fallback when crypto.subtle is unavailable", async () => {
    vi.stubGlobal(
      "createImageBitmap",
      vi.fn().mockImplementation(async () => ({ width: 400, height: 300, close: vi.fn() })),
    );
    // Remove SubtleCrypto and randomUUID to exercise both sha256FallbackHex and fallback ID generation
    vi.stubGlobal("crypto", {});

    const emptyRes = await loadPlanImageFile(new File([], "empty.png", { type: "image/png" }));
    expect(isOk(emptyRes)).toBe(true);
    if (isOk(emptyRes)) {
      expect(emptyRes.value.media.sha256).toBe(
        "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855",
      );
      expect(emptyRes.value.media.id).toMatch(/^media_/);
    }

    const abcRes = await loadPlanImageFile(new File(["abc"], "abc.png", { type: "image/png" }));
    expect(isOk(abcRes)).toBe(true);
    if (isOk(abcRes)) {
      expect(abcRes.value.media.sha256).toBe(
        "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad",
      );
    }

    const multiBlockRes = await loadPlanImageFile(
      new File(["abcdbcdecdefdefgefghfghighijhijkijkljklmklmnlmnomnopnopq"], "multi.png", {
        type: "image/png",
      }),
    );
    expect(isOk(multiBlockRes)).toBe(true);
    if (isOk(multiBlockRes)) {
      expect(multiBlockRes.value.media.sha256).toBe(
        "248d6a61d20638b8e5c026930c3e6039a33ce45964ff2167f6ecedd419db06c1",
      );
    }
  });

  it("handles createImageBitmap decode errors and non-positive dimensions cleanly", async () => {
    vi.stubGlobal("createImageBitmap", vi.fn().mockRejectedValue(new Error("Corrupt image bytes")));
    const badJpeg = new File([new Uint8Array([255, 216, 255])], "corrupt.jpg", {
      type: "image/jpeg",
    });

    const corruptResult = await loadPlanImageFile(badJpeg);
    expect(isErr(corruptResult)).toBe(true);
    if (isErr(corruptResult)) {
      expect(corruptResult.error.code).toBe("DECODE_FAILED");
    }

    const closeSpy = vi.fn();
    vi.stubGlobal(
      "createImageBitmap",
      vi.fn().mockResolvedValue({ width: 0, height: 100, close: closeSpy }),
    );
    const zeroDimResult = await loadPlanImageFile(badJpeg);
    expect(isErr(zeroDimResult) && zeroDimResult.error.code).toBe("DECODE_FAILED");
    expect(closeSpy).toHaveBeenCalledTimes(1);
  });

  it("falls back to HTML Image decoding when createImageBitmap is unavailable", async () => {
    vi.stubGlobal("createImageBitmap", undefined);
    const createObjectURL = vi.spyOn(URL, "createObjectURL").mockReturnValue("blob:test-plan");
    const revokeObjectURL = vi.spyOn(URL, "revokeObjectURL").mockImplementation(() => {});

    let behavior: "ok" | "zero" | "error" = "ok";
    class MockImage {
      naturalWidth = 0;
      naturalHeight = 0;
      onload: (() => void) | null = null;
      onerror: (() => void) | null = null;
      set src(_value: string) {
        queueMicrotask(() => {
          if (behavior === "ok") {
            this.naturalWidth = 1024;
            this.naturalHeight = 768;
            this.onload?.();
          } else if (behavior === "zero") {
            this.naturalWidth = 0;
            this.naturalHeight = 0;
            this.onload?.();
          } else {
            this.onerror?.();
          }
        });
      }
    }
    vi.stubGlobal("Image", MockImage);

    const file = new File([new Uint8Array([1, 2, 3])], "fallback.png", { type: "image/png" });

    behavior = "ok";
    const okRes = await loadPlanImageFile(file);
    expect(isOk(okRes)).toBe(true);
    if (isOk(okRes)) {
      expect(okRes.value.media.width).toBe(1024);
      expect(okRes.value.media.height).toBe(768);
    }

    behavior = "zero";
    const zeroRes = await loadPlanImageFile(file);
    expect(isErr(zeroRes) && zeroRes.error.code).toBe("DECODE_FAILED");

    behavior = "error";
    const errRes = await loadPlanImageFile(file);
    expect(isErr(errRes) && errRes.error.code).toBe("DECODE_FAILED");

    expect(createObjectURL).toHaveBeenCalledTimes(3);
    expect(revokeObjectURL).toHaveBeenCalledTimes(3);
  });

  describe("createDefaultPdfRasterizer", () => {
    it("rejects PDFs larger than 15 MB", async () => {
      const rasterizer = createDefaultPdfRasterizer();
      const hugePdf = new File(["%PDF"], "huge.pdf", { type: "application/pdf" });
      Object.defineProperty(hugePdf, "size", { value: MAX_PLAN_FILE_BYTES + 1 });

      await expect(rasterizer.openPdf(hugePdf)).rejects.toThrow(/15 MB/i);
      expect(pdfjsMockState.getDocument).not.toHaveBeenCalled();
    });

    it("clamps oversized PDF pages to <= 4096px longest side, generates PNG + SHA-256, renders thumbnails, and disposes", async () => {
      const destroySpy = vi.fn().mockResolvedValue(undefined);
      const renderSpy = vi.fn().mockReturnValue({ promise: Promise.resolve() });

      const oversizedPage = {
        getViewport: vi.fn(({ scale }: { scale: number }) => ({
          width: 6000 * scale,
          height: 3000 * scale,
        })),
        render: renderSpy,
      };
      const normalPage = {
        getViewport: vi.fn(({ scale }: { scale: number }) => ({
          width: 1000 * scale,
          height: 800 * scale,
        })),
        render: renderSpy,
      };

      pdfjsMockState.getDocument.mockReturnValue({
        promise: Promise.resolve({
          numPages: 2,
          getPage: vi.fn(async (pageNum: number) => (pageNum === 1 ? oversizedPage : normalPage)),
        }),
        destroy: destroySpy,
      });

      const fakeCtx = {} as CanvasRenderingContext2D;
      vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockImplementation(
        (() => fakeCtx) as unknown as typeof HTMLCanvasElement.prototype.getContext,
      );
      vi.spyOn(HTMLCanvasElement.prototype, "toBlob").mockImplementation((cb) => {
        cb(new Blob(["abc"], { type: "image/png" }));
      });
      vi.spyOn(HTMLCanvasElement.prototype, "toDataURL").mockReturnValue(
        "data:image/png;base64,THUMB",
      );

      const rasterizer = createDefaultPdfRasterizer();
      const pdfFile = new File(["%PDF-1.7"], "plans.pdf", { type: "application/pdf" });
      const handle = await rasterizer.openPdf(pdfFile);

      expect(handle.pageCount).toBe(2);
      expect(pdfjsMockState.workerSrc.length).toBeGreaterThan(0);

      // Oversized 6000x3000 page clamped to 4096x2048
      const page1 = await handle.renderPage(1, 8000);
      expect(page1.media.width).toBe(4096);
      expect(page1.media.height).toBe(2048);
      expect(page1.media.mime).toBe("image/png");
      expect(page1.media.byte_size).toBe(3);
      expect(page1.media.sha256).toBe(
        "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad",
      );

      // Normal 1000x800 page renders at 2x crispness (2000x1600)
      const page2 = await handle.renderPage(2, MAX_PDF_RASTER_LONGEST_SIDE);
      expect(page2.media.width).toBe(2000);
      expect(page2.media.height).toBe(1600);

      // Thumbnail renders data URL
      const thumb = await handle.renderThumbnail(1, 160);
      expect(thumb).toBe("data:image/png;base64,THUMB");

      handle.dispose();
      expect(destroySpy).toHaveBeenCalledTimes(1);
    });

    it("handles missing canvas 2D context and null toBlob failures cleanly", async () => {
      const page = {
        getViewport: vi.fn(({ scale }: { scale: number }) => ({
          width: 800 * scale,
          height: 600 * scale,
        })),
        render: vi.fn().mockReturnValue({ promise: Promise.resolve() }),
      };

      pdfjsMockState.getDocument.mockReturnValue({
        promise: Promise.resolve({
          numPages: 1,
          getPage: vi.fn().mockResolvedValue(page),
        }),
        destroy: vi.fn().mockResolvedValue(undefined),
      });

      const getContextSpy = vi.spyOn(HTMLCanvasElement.prototype, "getContext");
      const toBlobSpy = vi.spyOn(HTMLCanvasElement.prototype, "toBlob");

      const rasterizer = createDefaultPdfRasterizer();
      const handle = await rasterizer.openPdf(
        new File(["%PDF-1.7"], "ctx-test.pdf", { type: "application/pdf" }),
      );

      // Missing 2D context
      getContextSpy.mockReturnValue(null);
      await expect(handle.renderPage(1, 4096)).rejects.toThrow(/Canvas 2D context is unavailable/i);
      await expect(handle.renderThumbnail(1)).resolves.toBe("");

      // Null blob from canvas.toBlob
      getContextSpy.mockImplementation(
        (() =>
          ({}) as CanvasRenderingContext2D) as unknown as typeof HTMLCanvasElement.prototype.getContext,
      );
      toBlobSpy.mockImplementation((cb) => cb(null));
      await expect(handle.renderPage(1, 4096)).rejects.toThrow(/Failed to rasterize PDF page/i);
    });
  });
});

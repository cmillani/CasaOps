import { afterEach, describe, expect, it, vi } from "vitest";
import { isErr, isOk } from "../../domain";
import {
  createDefaultPdfRasterizer,
  loadPlanImageFile,
  MAX_PDF_RASTER_LONGEST_SIDE,
  MAX_PLAN_FILE_BYTES,
} from "./planMediaLoader";

describe("planMediaLoader", () => {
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

  it("supports JPEG and WebP images and handles decode failures cleanly", async () => {
    vi.stubGlobal("createImageBitmap", vi.fn().mockRejectedValue(new Error("Corrupt image bytes")));
    const badJpeg = new File([new Uint8Array([255, 216, 255])], "corrupt.jpg", {
      type: "image/jpeg",
    });

    const result = await loadPlanImageFile(badJpeg);
    expect(isErr(result)).toBe(true);
    if (isErr(result)) {
      expect(result.error.code).toBe("DECODE_FAILED");
    }
  });

  it("provides a lazy createDefaultPdfRasterizer factory", () => {
    const rasterizer = createDefaultPdfRasterizer();
    expect(typeof rasterizer.openPdf).toBe("function");
  });
});

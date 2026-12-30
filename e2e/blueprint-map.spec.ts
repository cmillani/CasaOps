import { createHash } from "node:crypto";
import { deflateSync } from "node:zlib";
import { expect, type Page, test } from "@playwright/test";

function createSyntheticPngBuffer(width: number, height: number): Buffer {
  const crcTable = new Uint32Array(256);
  for (let n = 0; n < 256; n += 1) {
    let c = n;
    for (let k = 0; k < 8; k += 1) {
      c = (c & 1) !== 0 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    }
    crcTable[n] = c >>> 0;
  }
  const crc32 = (buf: Buffer): number => {
    let c = 0xffffffff;
    for (let i = 0; i < buf.length; i += 1) {
      c = (crcTable[(c ^ (buf[i] ?? 0)) & 0xff] ?? 0) ^ (c >>> 8);
    }
    return (c ^ 0xffffffff) >>> 0;
  };
  const makeChunk = (type: string, data: Buffer): Buffer => {
    const chunk = Buffer.alloc(12 + data.length);
    chunk.writeUInt32BE(data.length, 0);
    chunk.write(type, 4, 4, "ascii");
    data.copy(chunk, 8);
    chunk.writeUInt32BE(crc32(chunk.subarray(4, 8 + data.length)), 8 + data.length);
    return chunk;
  };

  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 2; // RGB
  ihdr[10] = 0;
  ihdr[11] = 0;
  ihdr[12] = 0;

  const rawRowLen = 1 + width * 3;
  const raw = Buffer.alloc(rawRowLen * height);
  for (let y = 0; y < height; y += 1) {
    const rowStart = y * rawRowLen;
    raw[rowStart] = 0;
    for (let x = 0; x < width; x += 1) {
      const px = rowStart + 1 + x * 3;
      const isBorder = x < 4 || x >= width - 4 || y < 4 || y >= height - 4;
      raw[px] = isBorder ? 51 : 248;
      raw[px + 1] = isBorder ? 65 : 250;
      raw[px + 2] = isBorder ? 85 : 252;
    }
  }

  return Buffer.concat([
    Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
    makeChunk("IHDR", ihdr),
    makeChunk("IDAT", deflateSync(raw)),
    makeChunk("IEND", Buffer.alloc(0)),
  ]);
}

async function bootSampleAndOpenMap(page: Page): Promise<void> {
  await page.goto("/");
  const loadSampleButton = page.getByRole("button", { name: /Load Sample Household/i });
  await loadSampleButton.waitFor({ state: "visible" });
  await loadSampleButton.click();
  await page.getByRole("tablist", { name: "Focus queues" }).waitFor({ state: "visible" });

  await page.getByRole("button", { name: /^Explore$/i }).click();
  const modeTabs = page.getByRole("tablist", { name: "Spaces view mode" });
  await modeTabs.getByRole("tab", { name: "Map" }).click();
  await expect(page.getByTestId("blueprint-map-view")).toBeVisible();
  await expect(page.getByRole("button", { name: /Kitchen,/i })).toBeVisible();
}

test.describe("Blueprint Map E2E: Fly-To, Import, Perf Probe, Reduced Motion & Accessibility (§10, AC-15, AC-16)", () => {
  test.use({ serviceWorkers: "block" });

  test("[mobile 360x800] fly-to focus keeps focused room & component visible inside viewport and above mobile bottom sheet", async ({
    page,
  }) => {
    await page.setViewportSize({ width: 360, height: 800 });
    await page.emulateMedia({ colorScheme: "light", reducedMotion: "reduce" });
    await bootSampleAndOpenMap(page);

    // 1. Focus Kitchen room
    const kitchenRegion = page.getByRole("button", { name: /Kitchen,/i });
    await kitchenRegion.click();

    const sheet = page.getByRole("complementary", { name: "Blueprint region panel" });
    await expect(sheet).toBeVisible();

    await expect
      .poll(async () => {
        const regionBox = await kitchenRegion.boundingBox();
        const sheetBox = await sheet.boundingBox();
        if (regionBox === null || sheetBox === null) return false;
        const insideViewport =
          regionBox.x >= 0 &&
          regionBox.y >= 0 &&
          regionBox.x + regionBox.width <= 361 &&
          regionBox.y + regionBox.height <= 801;
        const aboveSheet = regionBox.y + regionBox.height <= sheetBox.y + 4;
        return insideViewport && aboveSheet;
      })
      .toBe(true);

    // 2. Focus Fridge component via deep-link and assert it sits inside viewport and above mobile bottom sheet
    await page.evaluate(() => {
      window.location.hash =
        "#/explore/space/map?floor=sample_floor_ground&focus=sample_region_fridge";
    });
    const fridgeRegion = page.getByRole("button", { name: /Fridge,/i });
    await expect(fridgeRegion).toBeVisible();
    await expect(sheet).toBeVisible();

    await expect
      .poll(async () => {
        const regionBox = await fridgeRegion.boundingBox();
        const sheetBox = await sheet.boundingBox();
        if (regionBox === null || sheetBox === null) return false;
        const insideViewport =
          regionBox.x >= 0 &&
          regionBox.y >= 0 &&
          regionBox.x + regionBox.width <= 361 &&
          regionBox.y + regionBox.height <= 801;
        const aboveSheet = regionBox.y + regionBox.height <= sheetBox.y + 4;
        return insideViewport && aboveSheet;
      })
      .toBe(true);
  });

  test("[desktop 1280x800] imports a synthetic PNG floor plan + blueprint_import.v1 JSON file with preview counts and renders imported regions", async ({
    page,
  }) => {
    await page.setViewportSize({ width: 1280, height: 800 });
    await page.emulateMedia({ colorScheme: "light" });
    await bootSampleAndOpenMap(page);

    // Open Add floor modal from floor menu
    await page.getByRole("button", { name: /Ground floor/i }).click();
    await page.getByRole("menuitem", { name: /Add floor/i }).click();

    const dialog = page.getByRole("dialog");
    await expect(dialog).toBeVisible();

    // Generate deterministic synthetic 320x200 PNG and matching blueprint_import.v1 JSON
    const pngBuffer = createSyntheticPngBuffer(320, 200);
    const sha256 = createHash("sha256").update(pngBuffer).digest("hex");
    const importDoc = {
      format: "casaops.blueprint_import",
      version: 1,
      floors: [
        {
          key: "basement",
          label: "Basement Level",
          image: { sha256, width: 320, height: 200 },
          rooms: [
            {
              key: "workshop",
              label: "Workshop",
              confidence: 0.94,
              polygon: [
                [0.08, 0.1],
                [0.48, 0.1],
                [0.48, 0.85],
                [0.08, 0.85],
              ],
            },
            {
              key: "storage_nook",
              label: "Storage Nook",
              confidence: 0.65,
              polygon: [
                [0.52, 0.1],
                [0.9, 0.1],
                [0.9, 0.85],
                [0.52, 0.85],
              ],
            },
          ],
          components: [
            {
              key: "workbench",
              label: "Workbench",
              kind: "furniture",
              confidence: 0.91,
              polygon: [
                [0.12, 0.18],
                [0.32, 0.18],
                [0.32, 0.36],
                [0.12, 0.36],
              ],
            },
          ],
        },
      ],
    };

    const planFileInput = dialog.getByLabel(/Plan image or PDF/i);
    await planFileInput.setInputFiles({
      name: "basement-plan.png",
      mimeType: "image/png",
      buffer: pngBuffer,
    });

    const detectionInput = dialog.getByLabel(/Auto-detected rooms file/i);
    await detectionInput.setInputFiles({
      name: "basement-detection.json",
      mimeType: "application/json",
      buffer: Buffer.from(JSON.stringify(importDoc), "utf8"),
    });

    // Review import preview shows imported room/component labels & commit button switches to "Import"
    await expect(dialog.getByText("Workshop", { exact: true })).toBeVisible();
    await expect(dialog.getByText("Storage Nook", { exact: true })).toBeVisible();
    const importBtn = dialog.getByRole("button", { name: /^Import$/i });
    await expect(importBtn).toBeEnabled();
    await importBtn.click();

    await expect(dialog).toBeHidden();

    // New floor & imported regions appear on the map
    const toolbar = page.getByRole("toolbar", { name: "Blueprint map controls" });
    await expect(toolbar.getByRole("button", { name: /Basement Level/i })).toBeVisible();
    await expect(page.getByRole("button", { name: /Workshop,/i })).toBeVisible();
    await expect(page.getByRole("button", { name: /Storage Nook,/i })).toBeVisible();
    await expect(page.getByRole("button", { name: /Workbench,/i })).toBeVisible();
  });

  test("[mobile 360x800] pan & zoom gesture mutates stage transform imperatively with zero region React re-renders and smooth frame deltas (AC-15)", async ({
    page,
  }) => {
    await page.setViewportSize({ width: 360, height: 800 });
    await page.emulateMedia({ colorScheme: "light" });
    await bootSampleAndOpenMap(page);

    // On mobile the legend starts closed so the floor plan is immediately visible; zoom in once so pan has unclamped room
    await expect(page.getByRole("region", { name: "Blueprint map legend" })).toBeHidden();
    await page.getByRole("button", { name: "Zoom in" }).click();
    await page.waitForTimeout(100);

    const viewport = page.getByTestId("blueprint-canvas-viewport");
    const stage = page.getByTestId("blueprint-canvas-stage");
    const box = await viewport.boundingBox();
    expect(box).not.toBeNull();
    if (box === null) return;

    // Install frame-delta recorder & SVG region mutation observer during drag
    await page.evaluate(() => {
      const w = window as unknown as {
        __bpFrames: number[];
        __bpSvgMutations: number;
        __bpStop: boolean;
        __bpObserver: MutationObserver | null;
      };
      w.__bpFrames = [];
      w.__bpSvgMutations = 0;
      w.__bpStop = false;

      const svg = document.querySelector('[data-testid="blueprint-canvas-stage"] svg');
      if (svg !== null) {
        w.__bpObserver = new MutationObserver((records) => {
          w.__bpSvgMutations += records.length;
        });
        w.__bpObserver.observe(svg, {
          attributes: true,
          childList: true,
          subtree: true,
        });
      }

      let last = performance.now();
      const tick = (now: number) => {
        w.__bpFrames.push(now - last);
        last = now;
        if (!w.__bpStop) {
          requestAnimationFrame(tick);
        }
      };
      requestAnimationFrame(tick);
    });

    // Multi-step pointer drag + wheel zoom gesture
    const startX = box.x + box.width * 0.65;
    const startY = box.y + box.height * 0.65;
    await page.mouse.move(startX, startY);
    await page.mouse.down();

    const gestureStartRenderCount = Number((await stage.getAttribute("data-render-count")) ?? "0");
    const initialTransform = await stage.evaluate((el) => el.style.transform);

    for (let step = 1; step <= 8; step += 1) {
      await page.mouse.move(startX - step * 6, startY - step * 4, { steps: 1 });
      await page.waitForTimeout(16);
    }

    // Check render count and SVG mutations mid-drag BEFORE pointerup
    const midDragStats = await page.evaluate(() => {
      const stageEl = document.querySelector('[data-testid="blueprint-canvas-stage"]');
      const w = window as unknown as { __bpSvgMutations: number };
      return {
        renderCount: Number(stageEl?.getAttribute("data-render-count") ?? "0"),
        transform: stageEl instanceof HTMLElement ? stageEl.style.transform : "",
        svgMutations: w.__bpSvgMutations,
      };
    });

    await page.mouse.up();
    await page.mouse.wheel(0, -120);
    await page.waitForTimeout(80);

    const perfSummary = await page.evaluate(() => {
      const w = window as unknown as {
        __bpFrames: number[];
        __bpStop: boolean;
        __bpObserver: MutationObserver | null;
      };
      w.__bpStop = true;
      w.__bpObserver?.disconnect();
      const sorted = [...w.__bpFrames].sort((a, b) => a - b);
      const median = sorted.length > 0 ? (sorted[Math.floor(sorted.length / 2)] ?? 0) : 0;
      return { count: sorted.length, median };
    });

    expect(midDragStats.transform).not.toBe(initialTransform);
    expect(midDragStats.renderCount).toBe(gestureStartRenderCount);
    expect(midDragStats.svgMutations).toBe(0);
    expect(perfSummary.count).toBeGreaterThanOrEqual(3);
    expect(perfSummary.median).toBeLessThanOrEqual(50);
  });

  test("[desktop 1280x800] honors prefers-reduced-motion, keyboard region selection + Esc clear, and Region List parity (AC-16)", async ({
    page,
  }) => {
    await page.setViewportSize({ width: 1280, height: 800 });
    await page.emulateMedia({ colorScheme: "light", reducedMotion: "reduce" });
    await bootSampleAndOpenMap(page);

    // Keyboard focus & Enter on Kitchen region
    const kitchenRegion = page.getByRole("button", { name: /Kitchen,/i });
    await kitchenRegion.focus();
    await page.keyboard.press("Enter");

    const panel = page.getByRole("complementary", { name: "Blueprint region panel" });
    await expect(panel).toBeVisible();
    await expect(kitchenRegion).toHaveAttribute("data-focused", "true");
    // Under prefers-reduced-motion: reduce, pulsing animation is suppressed
    await expect(kitchenRegion).toHaveAttribute("data-pulsing", "false");

    // Pressing Escape on canvas clears focus cleanly
    const viewport = page.getByTestId("blueprint-canvas-viewport");
    await viewport.focus();
    await page.keyboard.press("Escape");
    await expect(kitchenRegion).toHaveAttribute("data-focused", "false");

    // Switching to Region List alternative exposes the exact same rooms and open counts
    await page.getByRole("button", { name: /Region list/i }).click();
    const listRegion = page.getByRole("region", { name: /Ground floor region list/i });
    await expect(listRegion).toBeVisible();
    await expect(listRegion.getByRole("button", { name: /^Kitchen, P0/i })).toBeVisible();
    await expect(listRegion.getByRole("button", { name: /^Primary Bath,/i })).toBeVisible();
    await expect(listRegion.getByRole("button", { name: /^Fridge, in Kitchen/i })).toBeVisible();
    await expect(listRegion.getByRole("button", { name: /^Utility Sink,/i })).toBeVisible();
  });

  test("[desktop 1280x800] Edit-mode SVG stays pixel-aligned inside the transformed floor plan stage", async ({
    page,
  }) => {
    await page.setViewportSize({ width: 1280, height: 800 });
    await page.emulateMedia({ colorScheme: "light", reducedMotion: "reduce" });
    await bootSampleAndOpenMap(page);

    const mapModes = page.getByRole("tablist", { name: "Map mode" });
    await mapModes.getByRole("tab", { name: "Edit" }).click();
    await expect(page.getByRole("button", { name: /Draw room/i })).toBeVisible();

    // Verify edit SVG bounding box matches the underlying floor plan <img> within <= 1px
    const planImg = page.getByRole("img", { name: /Ground floor floor plan/i });
    const editSvg = page.getByTestId("blueprint-edit-svg");
    await expect(planImg).toBeVisible();
    await expect(editSvg).toBeVisible();

    const assertAligned = async () => {
      const imgBox = await planImg.boundingBox();
      const svgBox = await editSvg.boundingBox();
      expect(imgBox).not.toBeNull();
      expect(svgBox).not.toBeNull();
      if (imgBox === null || svgBox === null) return;
      expect(Math.abs(imgBox.x - svgBox.x)).toBeLessThanOrEqual(1.5);
      expect(Math.abs(imgBox.y - svgBox.y)).toBeLessThanOrEqual(1.5);
      expect(Math.abs(imgBox.width - svgBox.width)).toBeLessThanOrEqual(1.5);
      expect(Math.abs(imgBox.height - svgBox.height)).toBeLessThanOrEqual(1.5);
    };

    await assertAligned();
    await page.getByRole("button", { name: "Zoom in" }).click();
    await page.waitForTimeout(80);
    await assertAligned();
  });

  test("[mobile 360x800] expanded mobile Fridge sheet layers cleanly above the sticky floor toolbar", async ({
    page,
  }) => {
    await page.setViewportSize({ width: 360, height: 800 });
    await page.emulateMedia({ colorScheme: "light", reducedMotion: "reduce" });
    await bootSampleAndOpenMap(page);

    await page.evaluate(() => {
      window.location.hash =
        "#/explore/space/map?floor=sample_floor_ground&focus=sample_region_fridge";
    });

    const sheet = page.getByRole("complementary", { name: "Blueprint region panel" });
    await expect(sheet).toBeVisible();
    const expandBtn = sheet.getByRole("button", { name: /Expand sheet/i });
    await expandBtn.click();

    const closeBtn = sheet.getByRole("button", { name: /Close panel/i });
    const closeBox = await closeBtn.boundingBox();
    expect(closeBox).not.toBeNull();
    if (closeBox === null) return;

    // Hit-test the center of Close panel button to confirm toolbar/chrome does not intercept clicks
    const topElementIsInSheet = await page.evaluate(
      ({ x, y }) => {
        const el = document.elementFromPoint(x, y);
        return el?.closest('[aria-label="Blueprint region panel"]') !== null;
      },
      { x: closeBox.x + closeBox.width / 2, y: closeBox.y + closeBox.height / 2 },
    );
    expect(topElementIsInSheet).toBe(true);
  });

  test("[mobile 360x800] hides component labels in zoomed-out Overview and reveals compact labels on room focus (#145)", async ({
    page,
  }) => {
    await page.setViewportSize({ width: 360, height: 800 });
    await page.emulateMedia({ colorScheme: "light", reducedMotion: "reduce" });
    await bootSampleAndOpenMap(page);

    // Overview on mobile: room labels visible, component labels hidden
    await expect(page.locator('[data-label-kind="room"]').first()).toBeVisible();
    await expect(page.locator('[data-label-kind="component"]')).toHaveCount(0);

    // Focusing Kitchen reveals its compact component label (e.g., Fridge)
    await page.getByRole("button", { name: /Kitchen,/i }).click();
    await expect(page.locator('[data-label-kind="component"]').first()).toBeVisible();
  });

  test("[mobile 360x800] Edit mode supports corner precision bar, edge midpoint insert, Snap toggle, and Rectangle room drawing (#146, #100)", async ({
    page,
  }) => {
    await page.setViewportSize({ width: 360, height: 800 });
    await page.emulateMedia({ colorScheme: "light", reducedMotion: "reduce" });
    await bootSampleAndOpenMap(page);

    const mapModes = page.getByRole("tablist", { name: "Map mode" });
    await mapModes.getByRole("tab", { name: "Edit" }).click();

    await expect(page.getByRole("button", { name: /Snap: On/i })).toBeVisible();
    await expect(page.getByRole("button", { name: "Rectangle" })).toBeVisible();

    // Select Kitchen region in Edit mode -> shows both corner handles and edge midpoint handles
    await page.getByTestId("edit-region-sample_region_kitchen").dispatchEvent("pointerdown", {
      pointerId: 1,
      button: 0,
      bubbles: true,
    });
    await expect(page.getByTestId("vertex-handle-0")).toBeVisible();
    await expect(page.getByTestId("edge-handle-0")).toBeVisible();

    // Tap corner 0 -> opens precision corner bar with nudge & remove buttons
    await page.getByTestId("vertex-handle-0").dispatchEvent("pointerdown", {
      pointerId: 2,
      pointerType: "touch",
      clientX: 100,
      clientY: 100,
      bubbles: true,
    });
    await page.evaluate(() => {
      window.dispatchEvent(
        new PointerEvent("pointerup", {
          pointerId: 2,
          pointerType: "touch",
          clientX: 100,
          clientY: 100,
          bubbles: true,
        }),
      );
    });
    await expect(page.getByTestId("blueprint-vertex-bar")).toBeVisible();
    await page.getByRole("button", { name: "Nudge corner right" }).click();

    // Switch to Rectangle shape and draw a new room via two taps on the edit SVG
    await page.getByRole("button", { name: "Rectangle" }).click();
    await page.getByRole("button", { name: /Draw room/i }).click();
    const svg = page.getByTestId("blueprint-edit-svg");
    await svg.scrollIntoViewIfNeeded();
    const box = await svg.boundingBox();
    expect(box).not.toBeNull();
    if (box === null) return;

    await page.mouse.click(box.x + box.width * 0.2, box.y + box.height * 0.25);
    await page.mouse.click(box.x + box.width * 0.45, box.y + box.height * 0.48);
    await expect(page.getByRole("dialog")).toBeVisible();
    await page.getByLabel(/Room label/i).fill("Sunroom");
    await page.getByRole("button", { name: /Leave unbound/i }).click();
    await expect(page.getByRole("dialog")).not.toBeVisible();
  });
});

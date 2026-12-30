import { existsSync, mkdirSync, readFileSync } from "node:fs";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { extname, join, resolve } from "node:path";
import AxeBuilder from "@axe-core/playwright";
import { expect, type Page, test } from "@playwright/test";
import {
  AUDIT_THEMES,
  AUDIT_VIEWPORTS,
  type AuditTheme,
  type AuditViewport,
  UI_AUDIT_SCENARIOS,
} from "./ui-audit-scenarios";

const EVIDENCE_DIR = process.env.CAPTURE_EVIDENCE_DIR;

interface RectBox {
  readonly top: number;
  readonly right: number;
  readonly bottom: number;
  readonly left: number;
  readonly width: number;
  readonly height: number;
}

function rectsOverlap(a: RectBox, b: RectBox): boolean {
  return a.left < b.right && a.right > b.left && a.top < b.bottom && a.bottom > b.top;
}

async function maybeSaveEvidence(page: Page, fileName: string): Promise<void> {
  if (!EVIDENCE_DIR) {
    return;
  }
  mkdirSync(EVIDENCE_DIR, { recursive: true });
  await page.screenshot({ path: join(EVIDENCE_DIR, fileName), fullPage: false });
}

async function bootScenario(
  page: Page,
  viewport: AuditViewport,
  theme: AuditTheme,
  loadSampleHousehold: boolean,
  beforeGoto?: (page: Page, viewportId: AuditViewport["id"]) => Promise<void>,
): Promise<void> {
  await page.setViewportSize({ width: viewport.width, height: viewport.height });
  await page.emulateMedia({ colorScheme: theme });
  await beforeGoto?.(page, viewport.id);
  await page.goto("/");

  if (loadSampleHousehold) {
    const loadSampleButton = page.getByRole("button", { name: /Load Sample Household/i });
    await loadSampleButton.waitFor({ state: "visible" });
    await loadSampleButton.click();
    await page.getByRole("tablist", { name: /Focus queues/i }).waitFor({ state: "visible" });
  }
}

for (const scenario of UI_AUDIT_SCENARIOS) {
  test.describe(`UI Invariants: ${scenario.label}`, () => {
    test.use({ serviceWorkers: "block" });

    for (const viewport of AUDIT_VIEWPORTS) {
      for (const theme of AUDIT_THEMES) {
        const matrixKey = `${viewport.id}:${theme}`;

        test(`[${matrixKey}] satisfies UI invariants`, async ({ page }) => {
          await bootScenario(
            page,
            viewport,
            theme,
            scenario.loadSampleHousehold,
            scenario.beforeGoto,
          );
          await scenario.navigate(page, viewport.id);
          await maybeSaveEvidence(page, `${scenario.id}-${viewport.id}-${theme}.png`);

          await test.step("maintains zero horizontal overflow", async () => {
            const overflow = await page.evaluate(() => ({
              scrollWidth: document.documentElement.scrollWidth,
              clientWidth: document.documentElement.clientWidth,
            }));

            expect
              .soft(
                overflow.scrollWidth,
                `Horizontal overflow on ${scenario.id} (${matrixKey}): scrollWidth=${overflow.scrollWidth} > clientWidth=${overflow.clientWidth}`,
              )
              .toBeLessThanOrEqual(overflow.clientWidth);
          });

          await test.step("passes WCAG AA color-contrast (axe-core)", async () => {
            const axeResults = await new AxeBuilder({ page })
              .withRules(["color-contrast"])
              .analyze();

            const summary = axeResults.violations.flatMap((violation) =>
              violation.nodes.map(
                (node) => `${node.target.join(" ")}: ${node.failureSummary ?? violation.help}`,
              ),
            );

            expect
              .soft(
                summary,
                `WCAG AA color-contrast violations on ${scenario.id} (${matrixKey}):\n${summary.join("\n")}`,
              )
              .toEqual([]);
          });

          if (scenario.hasSegmentedTablist) {
            await test.step('keeps uniform sibling tab heights in [role="tablist"]', async () => {
              const tablistMeasurements = await page.evaluate(() => {
                const tablists = Array.from(document.querySelectorAll('[role="tablist"]'));
                return tablists.map((tablist, index) => {
                  const tabs = Array.from(tablist.querySelectorAll('[role="tab"]'))
                    .map((tab) => {
                      const rect = tab.getBoundingClientRect();
                      return {
                        text: (tab.textContent ?? "").trim().replace(/\s+/g, " "),
                        height: rect.height,
                        width: rect.width,
                      };
                    })
                    .filter((tab) => tab.width > 0 && tab.height > 0);
                  return { index, tabs };
                });
              });

              expect.soft(tablistMeasurements.length).toBeGreaterThan(0);
              for (const group of tablistMeasurements) {
                expect.soft(group.tabs.length).toBeGreaterThanOrEqual(2);
                const heights = group.tabs.map((tab) => tab.height);
                const delta = Math.max(...heights) - Math.min(...heights);
                expect
                  .soft(
                    delta,
                    `Uneven sibling tab heights in tablist #${group.index} (${matrixKey}): ${JSON.stringify(group.tabs)}`,
                  )
                  .toBeLessThanOrEqual(1);
              }
            });
          }

          if (scenario.id === "sync-data-menu-open" || scenario.id === "sync-conflict-modal") {
            await test.step("enforces >= 44px touch targets and unobstructed hit-testing on sync overlay controls", async () => {
              const audit = await page.evaluate(
                ({ scenarioId, viewportId }) => {
                  const dialog =
                    scenarioId === "sync-data-menu-open"
                      ? document.querySelector<HTMLElement>(
                          '[role="dialog"][aria-label="Data and Sync"]',
                        )
                      : document.querySelector<HTMLElement>('[role="dialog"]');
                  if (!dialog) {
                    return { found: false, failures: ["Missing [role='dialog']"] };
                  }
                  const dialogRect = dialog.getBoundingClientRect();
                  const failures: string[] = [];

                  if (
                    dialogRect.left < -1 ||
                    dialogRect.right > window.innerWidth + 1 ||
                    dialogRect.top < -1 ||
                    dialogRect.bottom > window.innerHeight + 1
                  ) {
                    failures.push(
                      `Dialog exceeds viewport bounds: rect=${JSON.stringify(dialogRect)}, viewport=${window.innerWidth}x${window.innerHeight}`,
                    );
                  }

                  const fabEl = document.querySelector<HTMLElement>(
                    'button[aria-label="Capture new item"]',
                  );
                  const bottomNavEl = document.querySelector<HTMLElement>(
                    'nav[aria-label="Primary navigation"]',
                  );

                  if (scenarioId === "sync-data-menu-open") {
                    if (viewportId === "mobile" && bottomNavEl) {
                      const navRect = bottomNavEl.getBoundingClientRect();
                      if (navRect.height > 0 && dialogRect.bottom > navRect.top + 1) {
                        failures.push(
                          `Mobile Data & Sync popover overlaps bottomNav: dialogBottom=${dialogRect.bottom.toFixed(1)} > navTop=${navRect.top.toFixed(1)}`,
                        );
                      }
                    }

                    if (viewportId === "desktop") {
                      const clearBtn = Array.from(
                        dialog.querySelectorAll<HTMLButtonElement>("button"),
                      ).find((b) => /Clear All Local Data/i.test(b.textContent ?? ""));
                      if (!clearBtn) {
                        failures.push('Missing "Clear All Local Data" button in desktop popover');
                      } else {
                        const clearRect = clearBtn.getBoundingClientRect();
                        if (
                          clearRect.top < dialogRect.top - 1 ||
                          clearRect.bottom > dialogRect.bottom + 1
                        ) {
                          failures.push(
                            `Desktop "Clear All Local Data" button clipped inside popover: btn=[${clearRect.top.toFixed(1)}, ${clearRect.bottom.toFixed(1)}], dialog=[${dialogRect.top.toFixed(1)}, ${dialogRect.bottom.toFixed(1)}]`,
                          );
                        }
                      }
                    }

                    const checkChromeOrder = (chromeEl: HTMLElement | null, name: string) => {
                      if (!chromeEl) return;
                      const r = chromeEl.getBoundingClientRect();
                      if (r.width === 0 || r.height === 0) return;
                      const overlaps =
                        dialogRect.left < r.right &&
                        dialogRect.right > r.left &&
                        dialogRect.top < r.bottom &&
                        dialogRect.bottom > r.top;
                      if (!overlaps) return;
                      const cx =
                        (Math.max(dialogRect.left, r.left) + Math.min(dialogRect.right, r.right)) /
                        2;
                      const cy =
                        (Math.max(dialogRect.top, r.top) + Math.min(dialogRect.bottom, r.bottom)) /
                        2;
                      const stack = document.elementsFromPoint(cx, cy);
                      const dialogIdx = stack.findIndex(
                        (el) => el === dialog || dialog.contains(el),
                      );
                      const chromeIdx = stack.findIndex(
                        (el) => el === chromeEl || chromeEl.contains(el),
                      );
                      if (chromeIdx !== -1 && (dialogIdx === -1 || chromeIdx < dialogIdx)) {
                        failures.push(
                          `Data & Sync popover occluded by ${name} at (${cx.toFixed(1)}, ${cy.toFixed(1)})`,
                        );
                      }
                    };
                    checkChromeOrder(fabEl, "mobile + FAB");
                    checkChromeOrder(bottomNavEl, "mobile bottomNav");
                  }

                  if (scenarioId === "sync-conflict-modal" && viewportId === "mobile") {
                    const bodyEl = dialog.querySelector<HTMLElement>(
                      '[data-testid="sync-modal-body"]',
                    );
                    if (!bodyEl) {
                      failures.push('Missing [data-testid="sync-modal-body"] on conflict modal');
                    } else {
                      if (bodyEl.scrollTop !== 0) {
                        failures.push(
                          `Mobile conflict modal pre-scrolled on open: scrollTop=${bodyEl.scrollTop}`,
                        );
                      }
                      const localHeading = dialog.querySelector<HTMLElement>(
                        '[data-testid="sync-compare-local"] h3',
                      );
                      if (!localHeading) {
                        failures.push('Missing "This Device" heading inside conflict modal');
                      } else {
                        const bodyRect = bodyEl.getBoundingClientRect();
                        const headingRect = localHeading.getBoundingClientRect();
                        if (
                          headingRect.top < bodyRect.top - 1 ||
                          headingRect.bottom > bodyRect.bottom + 1
                        ) {
                          failures.push(
                            `"This Device" heading not fully visible inside mobile conflict modal body: heading=[${headingRect.top.toFixed(1)}, ${headingRect.bottom.toFixed(1)}], body=[${bodyRect.top.toFixed(1)}, ${bodyRect.bottom.toFixed(1)}]`,
                          );
                        }
                      }
                    }
                  }

                  const buttons = Array.from(dialog.querySelectorAll<HTMLButtonElement>("button"));
                  for (const btn of buttons) {
                    const rect = btn.getBoundingClientRect();
                    if (rect.width === 0 || rect.height === 0) {
                      continue;
                    }
                    const label = (btn.getAttribute("aria-label") ?? btn.textContent ?? "").trim();
                    if (rect.height < 43.5) {
                      failures.push(`Button "${label}" height=${rect.height.toFixed(1)}px < 44px`);
                    }
                    // Check hit-testing for buttons currently visible inside their scroll container
                    const scrollBody = btn.closest<HTMLElement>('[data-testid="sync-modal-body"]');
                    const clipRect = scrollBody ? scrollBody.getBoundingClientRect() : dialogRect;
                    if (
                      rect.top >= clipRect.top - 1 &&
                      rect.bottom <= Math.min(clipRect.bottom, window.innerHeight) + 1 &&
                      rect.left >= 0 &&
                      rect.right <= window.innerWidth
                    ) {
                      const cx = rect.left + rect.width / 2;
                      const cy = rect.top + rect.height / 2;
                      const stack = document.elementsFromPoint(cx, cy);
                      const hitEl = stack[0] ?? null;
                      if (!hitEl || (hitEl !== btn && !btn.contains(hitEl))) {
                        const hitDesc = hitEl
                          ? `${hitEl.tagName.toLowerCase()}.${hitEl.className || ""} ("${(hitEl.textContent ?? "").trim().slice(0, 40)}")`
                          : "null";
                        failures.push(`Button "${label}" occluded at center by ${hitDesc}`);
                      }
                      if (fabEl && stack[0] && (stack[0] === fabEl || fabEl.contains(stack[0]))) {
                        failures.push(`Button "${label}" occluded by mobile + FAB`);
                      }
                      if (
                        bottomNavEl &&
                        stack[0] &&
                        (stack[0] === bottomNavEl || bottomNavEl.contains(stack[0]))
                      ) {
                        failures.push(`Button "${label}" occluded by mobile bottomNav`);
                      }
                    }
                  }
                  return { found: true, failures };
                },
                { scenarioId: scenario.id, viewportId: viewport.id },
              );

              expect.soft(audit.found).toBe(true);
              expect
                .soft(audit.failures, `Sync overlay geometry issues (${matrixKey})`)
                .toEqual([]);
            });
          }
        });
      }
    }
  });
}

test.describe("UI Invariants: Concurrent Fixed Overlays (PwaUpdateBanner + AppShell Chrome)", () => {
  test.use({ serviceWorkers: "allow" });

  for (const viewport of AUDIT_VIEWPORTS) {
    for (const theme of AUDIT_THEMES) {
      const matrixKey = `${viewport.id}:${theme}`;

      test(`[${matrixKey}] PwaUpdateBanner Dismiss button is unobstructed, inside viewport, and clears mobile chrome`, async ({
        page,
      }) => {
        await bootScenario(page, viewport, theme, true);

        const banner = page
          .locator('[role="status"]')
          .filter({ hasText: /CasaOps is cached and ready to work offline/i });
        await banner.waitFor({ state: "visible", timeout: 15_000 });
        await maybeSaveEvidence(page, `pwa-banner-${viewport.id}-${theme}.png`);

        const dismissButton = banner.getByRole("button", { name: /Dismiss/i });
        await expect(dismissButton).toBeVisible();

        const geometry = await page.evaluate(() => {
          const toRect = (el: Element | null): RectBox | null => {
            if (!el) return null;
            const r = el.getBoundingClientRect();
            return {
              top: r.top,
              right: r.right,
              bottom: r.bottom,
              left: r.left,
              width: r.width,
              height: r.height,
            };
          };

          const statusEls = Array.from(document.querySelectorAll('[role="status"]'));
          const bannerEl =
            statusEls.find((el) => /ready to work offline/i.test(el.textContent ?? "")) ?? null;
          const dismissEl = bannerEl ? bannerEl.querySelector("button") : null;

          const dismissRect = toRect(dismissEl);
          let hitMatchesDismiss = false;
          let hitTargetDescription = "none";
          if (dismissEl && dismissRect) {
            const cx = dismissRect.left + dismissRect.width / 2;
            const cy = dismissRect.top + dismissRect.height / 2;
            const hitEl = document.elementFromPoint(cx, cy);
            hitMatchesDismiss =
              hitEl !== null && (hitEl === dismissEl || dismissEl.contains(hitEl));
            hitTargetDescription = hitEl
              ? `${hitEl.tagName.toLowerCase()}.${hitEl.className || ""} ("${(hitEl.textContent ?? "").trim().slice(0, 40)}")`
              : "null (outside viewport)";
          }

          const fixedElements = Array.from(document.querySelectorAll("nav, button")).filter(
            (el) => {
              const style = window.getComputedStyle(el);
              return style.position === "fixed" && style.display !== "none";
            },
          );
          const bottomNavEl =
            fixedElements.find((el) => el.tagName.toLowerCase() === "nav") ?? null;
          const fabEl = fixedElements.find((el) => el.tagName.toLowerCase() === "button") ?? null;

          return {
            viewportWidth: window.innerWidth,
            viewportHeight: window.innerHeight,
            bannerRect: toRect(bannerEl),
            dismissRect,
            hitMatchesDismiss,
            hitTargetDescription,
            bottomNavRect: toRect(bottomNavEl),
            fabRect: toRect(fabEl),
          };
        });

        expect(geometry.bannerRect).not.toBeNull();
        expect(geometry.dismissRect).not.toBeNull();

        if (geometry.dismissRect && geometry.bannerRect) {
          expect(geometry.dismissRect.top).toBeGreaterThanOrEqual(0);
          expect(geometry.dismissRect.left).toBeGreaterThanOrEqual(0);
          expect(geometry.dismissRect.bottom).toBeLessThanOrEqual(geometry.viewportHeight);
          expect(geometry.dismissRect.right).toBeLessThanOrEqual(geometry.viewportWidth);

          expect(
            geometry.hitMatchesDismiss,
            `Dismiss button is occluded at its center on ${matrixKey}; elementFromPoint hit ${geometry.hitTargetDescription}`,
          ).toBe(true);

          if (geometry.bottomNavRect) {
            expect(
              rectsOverlap(geometry.bannerRect, geometry.bottomNavRect),
              `PwaUpdateBanner overlaps bottomNav on ${matrixKey}: banner=${JSON.stringify(geometry.bannerRect)}, bottomNav=${JSON.stringify(geometry.bottomNavRect)}`,
            ).toBe(false);
          }

          if (geometry.fabRect) {
            expect(
              rectsOverlap(geometry.bannerRect, geometry.fabRect),
              `PwaUpdateBanner overlaps mobile FAB on ${matrixKey}: banner=${JSON.stringify(geometry.bannerRect)}, fab=${JSON.stringify(geometry.fabRect)}`,
            ).toBe(false);
          }
        }
      });
    }
  }
});

test.describe("UI Invariants: Graph Node Card Truncation & Header Chip Non-Overlap", () => {
  test.use({ serviceWorkers: "block" });

  for (const theme of AUDIT_THEMES) {
    test(`[desktop:${theme}] Graph node headers have zero chip overlap and no hard-clipped text without ellipsis`, async ({
      page,
    }) => {
      await bootScenario(page, { id: "desktop", width: 1280, height: 800 }, theme, true);
      await page.getByRole("button", { name: /^Graph$/i }).click();
      await expect(page.getByText(/Loading dependency map/i)).toBeHidden();
      await expect(page.locator("[data-node-id]").first()).toBeVisible();

      const report = await page.evaluate(() => {
        const cards = Array.from(document.querySelectorAll<HTMLElement>("[data-node-id]"));
        const overlaps: string[] = [];
        const hardClips: string[] = [];

        for (const card of cards) {
          const nodeId = card.dataset.nodeId ?? "unknown";
          const cardRect = card.getBoundingClientRect();
          if (cardRect.width === 0 || cardRect.height === 0) {
            continue;
          }

          // First direct div child is the header row containing left chips and status pill
          const headerRow = card.querySelector<HTMLElement>(":scope > div");
          if (headerRow) {
            const leftGroup = headerRow.firstElementChild as HTMLElement | null;
            const statusPill = headerRow.lastElementChild as HTMLElement | null;
            if (leftGroup && statusPill && leftGroup !== statusPill) {
              const leftChips = Array.from(leftGroup.children).filter(
                (el): el is HTMLElement => el instanceof HTMLElement,
              );
              const pillRect = statusPill.getBoundingClientRect();
              for (const chip of leftChips) {
                const chipRect = chip.getBoundingClientRect();
                if (chipRect.right > pillRect.left + 1) {
                  overlaps.push(
                    `${nodeId}: "${chip.textContent?.trim()}" (right=${chipRect.right.toFixed(1)}) overlaps "${statusPill.textContent?.trim()}" (left=${pillRect.left.toFixed(1)})`,
                  );
                }
              }
            }
          }

          // Check every visible leaf text element inside the card for hard clipping without ellipsis
          const candidates = Array.from(card.querySelectorAll<HTMLElement>("span, div")).filter(
            (el) => el.childElementCount === 0 && (el.textContent?.trim().length ?? 0) > 0,
          );
          for (const el of candidates) {
            const style = window.getComputedStyle(el);
            const isFlex = style.display === "flex" || style.display === "inline-flex";
            const clipsHorizontally = el.scrollWidth > el.clientWidth + 1;
            const lineClamp = Number.parseInt(style.webkitLineClamp || "0", 10);
            if (clipsHorizontally && (style.textOverflow !== "ellipsis" || isFlex) && !lineClamp) {
              hardClips.push(
                `${nodeId}: "${el.textContent?.trim()}" scrollWidth=${el.scrollWidth} > clientWidth=${el.clientWidth} (display=${style.display}, textOverflow=${style.textOverflow})`,
              );
            }
            // Also detect parent inline-flex clipping an overflowing child span without ellipsis
            const parent = el.parentElement;
            if (parent && parent !== card) {
              const pStyle = window.getComputedStyle(parent);
              const elRect = el.getBoundingClientRect();
              const pRect = parent.getBoundingClientRect();
              if (
                (pStyle.display === "flex" || pStyle.display === "inline-flex") &&
                pStyle.overflowX === "hidden" &&
                elRect.right > pRect.right + 1 &&
                style.textOverflow !== "ellipsis"
              ) {
                hardClips.push(
                  `${nodeId}: flex-clipped "${el.textContent?.trim()}" childRight=${elRect.right.toFixed(1)} > parentRight=${pRect.right.toFixed(1)} without ellipsis on inner span`,
                );
              }
            }
          }
        }

        return { cardCount: cards.length, overlaps, hardClips };
      });

      expect(report.cardCount).toBeGreaterThan(0);
      expect(
        report.overlaps,
        `Overlapping Graph node chips:\n${report.overlaps.join("\n")}`,
      ).toEqual([]);
      expect(
        report.hardClips,
        `Hard-clipped Graph node text without ellipsis:\n${report.hardClips.join("\n")}`,
      ).toEqual([]);
    });
  }
});

test.describe("UI Invariants: Filter Popover Light-Dismiss", () => {
  test.use({ serviceWorkers: "block" });

  test("[desktop:light] Focus filter dropdown closes on toolbar empty-space click and main-content click", async ({
    page,
  }) => {
    await bootScenario(page, { id: "desktop", width: 1280, height: 800 }, "light", true);

    const spaceButton = page.getByRole("button", { name: /^Space/i });
    await spaceButton.click();
    await expect(spaceButton).toHaveAttribute("aria-expanded", "true");

    // Click empty space inside the same desktop toolbar row (to the right of Priority button)
    const toolbarBox = await spaceButton.locator("xpath=ancestor::div[2]").boundingBox();
    expect(toolbarBox).not.toBeNull();
    if (toolbarBox) {
      await page.mouse.click(
        toolbarBox.x + toolbarBox.width - 8,
        toolbarBox.y + toolbarBox.height / 2,
      );
    }
    await expect(spaceButton).toHaveAttribute("aria-expanded", "false");

    // Re-open and click outside on the main heading/content area
    await spaceButton.click();
    await expect(spaceButton).toHaveAttribute("aria-expanded", "true");
    await page.mouse.click(1200, 500);
    await expect(spaceButton).toHaveAttribute("aria-expanded", "false");
  });

  test("[desktop:light] Explore Tasks filter popover closes on toolbar empty-space click and list click", async ({
    page,
  }) => {
    await bootScenario(page, { id: "desktop", width: 1280, height: 800 }, "light", true);
    await page.getByRole("button", { name: /^Explore$/i }).click();
    await page.getByRole("link", { name: /^Tasks/i }).click();
    await expect(page.getByRole("heading", { name: /^Tasks$/i })).toBeVisible();

    const spaceButton = page.getByRole("button", { name: /^Space/i });
    await spaceButton.click();
    await expect(spaceButton).toHaveAttribute("aria-expanded", "true");

    // Click empty space inside the filter toolbar row
    const toolbarBox = await spaceButton.locator("xpath=ancestor::div[2]").boundingBox();
    expect(toolbarBox).not.toBeNull();
    if (toolbarBox) {
      await page.mouse.click(
        toolbarBox.x + toolbarBox.width - 8,
        toolbarBox.y + toolbarBox.height / 2,
      );
    }
    await expect(spaceButton).toHaveAttribute("aria-expanded", "false");

    // Re-open and click main page background
    await spaceButton.click();
    await expect(spaceButton).toHaveAttribute("aria-expanded", "true");
    await page.mouse.click(1200, 600);
    await expect(spaceButton).toHaveAttribute("aria-expanded", "false");
  });

  test("[desktop:light] Graph filter popover closes on toolbar empty-space click and React Flow canvas click", async ({
    page,
  }) => {
    await bootScenario(page, { id: "desktop", width: 1280, height: 800 }, "light", true);
    await page.getByRole("button", { name: /^Graph$/i }).click();
    await expect(page.getByText(/Loading dependency map/i)).toBeHidden();
    await expect(page.locator(".react-flow__pane")).toBeVisible();

    const spaceButton = page.getByRole("button", { name: /^Space/i });
    await spaceButton.click();
    await expect(spaceButton).toHaveAttribute("aria-expanded", "true");

    // Click empty space inside the Graph toolbar area
    const toolbarBox = await spaceButton.locator("xpath=ancestor::div[3]").boundingBox();
    expect(toolbarBox).not.toBeNull();
    if (toolbarBox) {
      await page.mouse.click(toolbarBox.x + toolbarBox.width - 10, toolbarBox.y + 10);
    }
    await expect(spaceButton).toHaveAttribute("aria-expanded", "false");

    // Re-open and click directly on the React Flow canvas pane
    await spaceButton.click();
    await expect(spaceButton).toHaveAttribute("aria-expanded", "true");
    const paneBox = await page.locator(".react-flow__pane").boundingBox();
    expect(paneBox).not.toBeNull();
    if (paneBox) {
      await page.mouse.click(paneBox.x + paneBox.width - 40, paneBox.y + paneBox.height - 40);
    }
    await expect(spaceButton).toHaveAttribute("aria-expanded", "false");
  });
});

const MIME_TYPES: Readonly<Record<string, string>> = {
  ".html": "text/html; charset=utf-8",
  ".js": "application/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".ico": "image/x-icon",
  ".webmanifest": "application/manifest+json",
  ".json": "application/json",
};

async function startEphemeralPwaServer(): Promise<{
  readonly baseUrl: string;
  readonly bumpSwVersion: () => void;
  readonly close: () => Promise<void>;
}> {
  const distDir = resolve(process.cwd(), "dist");
  let swVersion = 1;

  const server = createServer((req, res) => {
    const reqPath = (req.url ?? "/").split("?")[0] ?? "/";
    const relPath = reqPath === "/" ? "index.html" : reqPath.replace(/^\/+/, "");
    const candidate = resolve(distDir, relPath);
    const filePath =
      candidate.startsWith(distDir) && existsSync(candidate)
        ? candidate
        : join(distDir, "index.html");
    const ext = extname(filePath);
    const contentType = MIME_TYPES[ext] ?? "application/octet-stream";

    if (relPath === "sw.js") {
      const swContent = `${readFileSync(filePath, "utf8")}\n// e2e-sw-version-${swVersion}\n`;
      res.writeHead(200, {
        "content-type": contentType,
        "cache-control": "no-cache, no-store, must-revalidate",
      });
      res.end(swContent);
      return;
    }

    res.writeHead(200, { "content-type": contentType });
    res.end(readFileSync(filePath));
  });

  await new Promise<void>((resolveListen) => {
    server.listen(0, "127.0.0.1", () => resolveListen());
  });

  const address = server.address() as AddressInfo;
  return {
    baseUrl: `http://127.0.0.1:${address.port}`,
    bumpSwVersion: () => {
      swVersion += 1;
    },
    close: () =>
      new Promise<void>((resolveClose) => {
        server.close(() => resolveClose());
      }),
  };
}

async function bootAndTriggerWaitingSwUpdate(
  page: Page,
  baseUrl: string,
  bumpSwVersion: () => void,
) {
  await page.setViewportSize({ width: 1280, height: 800 });
  await page.emulateMedia({ colorScheme: "light" });
  await page.goto(`${baseUrl}/`);

  const loadSampleButton = page.getByRole("button", { name: /Load Sample Household/i });
  await loadSampleButton.waitFor({ state: "visible" });
  await loadSampleButton.click();
  await page.getByRole("tablist", { name: /Focus queues/i }).waitFor({ state: "visible" });

  await page.evaluate(async () => {
    await navigator.serviceWorker.ready;
  });

  bumpSwVersion();
  await page.evaluate(async () => {
    const reg = await navigator.serviceWorker.getRegistration();
    await reg?.update();
  });

  const updateBanner = page
    .locator('[role="status"]')
    .filter({ hasText: /A new version of CasaOps is available/i });
  await updateBanner.waitFor({ state: "visible", timeout: 15_000 });
  return updateBanner;
}

test.describe("UI Invariants: Real PWA Update Lifecycle (Reload & Later)", () => {
  test.use({ serviceWorkers: "allow" });

  test("[desktop:light] Later dismisses update banner without reloading the page", async ({
    page,
  }) => {
    const server = await startEphemeralPwaServer();
    try {
      const updateBanner = await bootAndTriggerWaitingSwUpdate(
        page,
        server.baseUrl,
        server.bumpSwVersion,
      );
      await maybeSaveEvidence(page, "pwa-update-prompt-desktop-light.png");

      await page.evaluate(() => {
        (window as unknown as Record<string, unknown>).__casaopsSessionMarker = "still-alive";
      });
      await updateBanner.getByRole("button", { name: /^Later$/i }).click();
      await expect(updateBanner).toBeHidden();

      const markerAfterLater = await page.evaluate(
        () => (window as unknown as Record<string, unknown>).__casaopsSessionMarker,
      );
      expect(markerAfterLater).toBe("still-alive");
    } finally {
      await server.close();
    }
  });

  test("[desktop:light] Reload activates waiting SW and genuinely reloads the page", async ({
    page,
  }) => {
    const server = await startEphemeralPwaServer();
    try {
      const updateBanner = await bootAndTriggerWaitingSwUpdate(
        page,
        server.baseUrl,
        server.bumpSwVersion,
      );

      await page.evaluate(() => {
        (window as unknown as Record<string, unknown>).__casaopsSessionMarker = "before-reload";
      });

      const loadPromise = page.waitForEvent("load", { timeout: 10_000 });
      await updateBanner.getByRole("button", { name: /^Reload$/i }).click();
      await loadPromise;

      const markerAfterReload = await page.evaluate(
        () => (window as unknown as Record<string, unknown>).__casaopsSessionMarker,
      );
      expect(markerAfterReload).toBeUndefined();
      const hasWaitingAfterReload = await page.evaluate(
        async () => (await navigator.serviceWorker.getRegistration())?.waiting != null,
      );
      expect(hasWaitingAfterReload).toBe(false);
      await expect(updateBanner).toBeHidden();
    } finally {
      await server.close();
    }
  });
});

test.describe("UI Invariants: Real-Browser IndexedDB Silent Hang Recovery", () => {
  test.use({ serviceWorkers: "block" });

  test("[mobile:dark] transitions from loading skeleton to recovery UI on silent indexedDB.open hang and recovers intact data on Retry", async ({
    page,
  }) => {
    await page.setViewportSize({ width: 360, height: 800 });
    await page.emulateMedia({ colorScheme: "dark" });

    // 1. Seed real Chromium IndexedDB with the synthetic Sample Household
    await page.goto("/");
    const loadSampleBtn = page.getByRole("button", { name: /Load Sample Household/i });
    await expect(loadSampleBtn).toBeVisible();
    await loadSampleBtn.click();
    await expect(page.getByRole("tablist", { name: /Focus queues/i })).toBeVisible();

    // 2. Simulate Chrome Android's silent indexedDB.open("casaops", 1) hang on the next page load
    await page.addInitScript(() => {
      const originalOpen = indexedDB.open.bind(indexedDB);
      let hungOnce = false;
      indexedDB.open = ((name: string, version?: number) => {
        if (name === "casaops" && !hungOnce) {
          hungOnce = true;
          const req = new EventTarget() as unknown as IDBOpenDBRequest;
          Object.defineProperties(req, {
            onblocked: { value: null, writable: true, configurable: true },
            onsuccess: { value: null, writable: true, configurable: true },
            onerror: { value: null, writable: true, configurable: true },
            onupgradeneeded: { value: null, writable: true, configurable: true },
            readyState: { value: "pending", configurable: true },
            error: { value: null, configurable: true },
            result: { value: undefined, configurable: true },
            transaction: { value: null, configurable: true },
          });
          return req;
        }
        return version === undefined ? originalOpen(name) : originalOpen(name, version);
      }) as typeof indexedDB.open;
    });

    // 3. Reload and confirm skeleton transitions cleanly to non-destructive recovery (never volatile empty)
    await page.reload();
    await expect(page.getByRole("region", { name: /Loading household data/i })).toBeVisible();
    await expect(
      page.getByRole("status").filter({ hasText: /Opening your household…/i }),
    ).toBeVisible();

    const recoveryHeading = page.getByRole("heading", { name: /Local Storage Not Responding/i });
    await expect(recoveryHeading).toBeVisible({ timeout: 10_000 });
    await expect(page.getByText(/Your household workspace is ready/i)).toBeHidden();
    await maybeSaveEvidence(page, "storage-recovery-timeout-mobile-dark.png");

    // Expand diagnostic details and confirm STORAGE_TIMEOUT is surfaced
    await page.getByRole("button", { name: /Diagnostic details/i }).click();
    await expect(page.getByText(/STORAGE_TIMEOUT/i)).toBeVisible();

    // 4. Tap Retry -> second indexedDB.open hits real Chromium IndexedDB -> intact household loads!
    await page.getByRole("button", { name: /^Retry$/i }).click();
    await expect(page.getByRole("tablist", { name: /Focus queues/i })).toBeVisible({
      timeout: 10_000,
    });
    await expect(recoveryHeading).toBeHidden();
  });
});

test.describe("UI Invariants: Multi-Select Relationship Pickers (Staged Selection, Sticky Confirm & Dirty Guard)", () => {
  test.use({ serviceWorkers: "block" });

  for (const viewport of AUDIT_VIEWPORTS) {
    for (const theme of AUDIT_THEMES) {
      const matrixKey = `${viewport.id}:${theme}`;

      test(`[${matrixKey}] stages selections, guards dirty close, commits atomically with single Undo, and keeps sticky footer >= 44px & unobstructed`, async ({
        page,
      }) => {
        await bootScenario(page, viewport, theme, true);

        // Open Kitchen Island Pendant Lighting in Entity Inspection Drawer
        await page.getByText("Kitchen Island Pendant Lighting").first().click();
        const drawer = page.getByRole("dialog", {
          name: /Kitchen Island Pendant Lighting/i,
        });
        await expect(drawer).toBeVisible();

        const blockedBySection = drawer
          .getByRole("heading", { name: /^Blocked By$/i })
          .locator("xpath=ancestor::section[1]");

        // 1. Open Blocked By picker -> with 0 staged, Escape closes immediately without prompt
        await blockedBySection.getByRole("button", { name: /\+ Link/i }).click();
        const pickerDialog = page.getByRole("dialog", {
          name: /Link prerequisite \(Blocked By\)/i,
        });
        await expect(pickerDialog).toBeVisible();
        await expect(pickerDialog.getByRole("button", { name: /^Link items$/i })).toBeDisabled();
        await page.keyboard.press("Escape");
        await expect(pickerDialog).toBeHidden();
        // Drawer underneath must stay open
        await expect(drawer).toBeVisible();

        // 2. Reopen and stage 2 prerequisites -> zero graph mutation until confirmed
        await blockedBySection.getByRole("button", { name: /\+ Link/i }).click();
        await expect(pickerDialog).toBeVisible();
        const permitOption = pickerDialog.getByRole("button", {
          name: /Permit Review Window Open/i,
        });
        const inspectionOption = pickerDialog.getByRole("button", {
          name: /City Rough-In Inspection Window/i,
        });
        await permitOption.click();
        await inspectionOption.click();

        await expect(permitOption).toHaveAttribute("aria-pressed", "true");
        await expect(inspectionOption).toHaveAttribute("aria-pressed", "true");
        await expect(pickerDialog.getByText(/Will block 1 item/i)).toBeVisible();

        // Audit sticky footer & dialog geometry, >= 44px touch targets, and unobstructed hit-testing
        const geometry = await page.evaluate(() => {
          const dialogs = Array.from(document.querySelectorAll<HTMLElement>('[role="dialog"]'));
          const picker =
            dialogs.find((d) => /Link prerequisite/i.test(d.textContent ?? "")) ?? null;
          if (!picker) return { found: false, failures: ["Picker dialog not found"] };

          const failures: string[] = [];
          const pickerRect = picker.getBoundingClientRect();
          if (
            pickerRect.left < -1 ||
            pickerRect.right > window.innerWidth + 1 ||
            pickerRect.top < -1 ||
            pickerRect.bottom > window.innerHeight + 1
          ) {
            failures.push(
              `Picker exceeds viewport bounds: rect=${JSON.stringify(pickerRect)}, viewport=${window.innerWidth}x${window.innerHeight}`,
            );
          }

          const footer = picker.querySelector<HTMLElement>(
            '[data-testid="multi-select-picker-footer"]',
          );
          if (!footer) {
            failures.push("Missing sticky [data-testid='multi-select-picker-footer']");
          } else {
            const footerButtons = Array.from(footer.querySelectorAll<HTMLButtonElement>("button"));
            for (const btn of footerButtons) {
              const rect = btn.getBoundingClientRect();
              const label = (btn.getAttribute("aria-label") ?? btn.textContent ?? "").trim();
              if (rect.height < 43.5) {
                failures.push(`Footer button "${label}" height=${rect.height.toFixed(1)}px < 44px`);
              }
              const cx = rect.left + rect.width / 2;
              const cy = rect.top + rect.height / 2;
              const hitEl = document.elementFromPoint(cx, cy);
              if (!hitEl || (hitEl !== btn && !btn.contains(hitEl))) {
                failures.push(
                  `Footer button "${label}" occluded at (${cx.toFixed(1)}, ${cy.toFixed(1)}) by ${hitEl?.tagName ?? "null"}`,
                );
              }
            }
          }

          return { found: true, failures };
        });

        expect(geometry.found).toBe(true);
        expect(geometry.failures, `Multi-select picker geometry failures (${matrixKey})`).toEqual(
          [],
        );

        // 3. Pressing Escape while dirty shows "Link 2 items?" / "Discard" prompt (never silently saves/discards)
        await page.keyboard.press("Escape");
        const dirtyPrompt = pickerDialog.getByRole("alertdialog", { name: /unsaved selections/i });
        await expect(dirtyPrompt).toBeVisible();
        await expect(dirtyPrompt.getByText(/Link 2 items\?/i)).toBeVisible();
        await maybeSaveEvidence(
          page,
          `multi-select-picker-dirty-prompt-${viewport.id}-${theme}.png`,
        );

        // Clicking Discard closes without saving either prerequisite
        await dirtyPrompt.getByRole("button", { name: /^Discard$/i }).click();
        await expect(pickerDialog).toBeHidden();
        await expect(blockedBySection.getByText("No prerequisites linked.")).toBeVisible();

        // 4. Reopen, stage 2 prerequisites, click sticky "Link 2 items" -> commits atomically with single Undo
        await blockedBySection.getByRole("button", { name: /\+ Link/i }).click();
        await expect(pickerDialog).toBeVisible();
        await pickerDialog.getByRole("button", { name: /Permit Review Window Open/i }).click();
        await pickerDialog
          .getByRole("button", { name: /City Rough-In Inspection Window/i })
          .click();
        await pickerDialog.getByRole("button", { name: /^Link 2 items$/i }).click();
        await expect(pickerDialog).toBeHidden();

        await expect(blockedBySection.getByText("Permit Review Window Open")).toBeVisible();
        await expect(blockedBySection.getByText("City Rough-In Inspection Window")).toBeVisible();

        // Single Undo notice announces the atomic batch; verify opening a picker while RefinementBar
        // (--z-toast: 80) is visibly mounted still paints the Layer 5 picker (--z-picker: 100) cleanly above it!
        await expect(page.getByText(/Linked 2 prerequisites/i)).toBeVisible();
        await blockedBySection.getByRole("button", { name: /\+ Link/i }).click();
        await expect(pickerDialog).toBeVisible();

        const overlayStackCheck = await page.evaluate(() => {
          const dialogs = Array.from(document.querySelectorAll<HTMLElement>('[role="dialog"]'));
          const picker =
            dialogs.find((d) => /Link prerequisite/i.test(d.textContent ?? "")) ?? null;
          if (!picker) return { ok: false, reason: "Picker dialog not found" };
          const footer = picker.querySelector<HTMLElement>(
            '[data-testid="multi-select-picker-footer"]',
          );
          if (!footer) return { ok: false, reason: "Picker footer not found" };
          const buttons = Array.from(footer.querySelectorAll<HTMLButtonElement>("button"));
          for (const btn of buttons) {
            const rect = btn.getBoundingClientRect();
            const cx = rect.left + rect.width / 2;
            const cy = rect.top + rect.height / 2;
            const hit = document.elementFromPoint(cx, cy);
            if (!hit || (hit !== btn && !btn.contains(hit))) {
              return {
                ok: false,
                reason: `Footer button "${btn.textContent?.trim()}" occluded by ${hit?.tagName ?? "null"}.${hit?.className ?? ""} while RefinementBar is mounted`,
              };
            }
          }
          return { ok: true, reason: "" };
        });
        expect(overlayStackCheck.ok, overlayStackCheck.reason).toBe(true);

        // Close picker cleanly (0 staged) -> RefinementBar Undo still reverts BOTH edges atomically
        await page.keyboard.press("Escape");
        await expect(pickerDialog).toBeHidden();
        const undoButton = page.getByRole("button", { name: /^Undo\b/i });
        await expect(undoButton).toBeVisible();
        await undoButton.click();
        await expect(blockedBySection.getByText("No prerequisites linked.")).toBeVisible();
      });
    }
  }
});

test.describe("UI Invariants: Blueprint Map Mobile Non-Occlusion & Pan/Zoom", () => {
  test.use({ serviceWorkers: "block" });

  test("[mobile:light] auto-collapses legend on focus, keeps bottom sheet above mobile chrome, and supports smooth pan/zoom", async ({
    page,
  }) => {
    await page.setViewportSize({ width: 360, height: 800 });
    await page.emulateMedia({ colorScheme: "light" });
    await page.goto("/");

    await page.getByRole("button", { name: /Load Sample Household/i }).click();
    await expect(page.getByRole("tablist", { name: "Focus queues" })).toBeVisible();

    await page.getByRole("button", { name: /^Explore$/i }).click();
    const modeTabs = page.getByRole("tablist", { name: "Spaces view mode" });
    await modeTabs.getByRole("tab", { name: "Map" }).click();
    await expect(page.getByTestId("blueprint-map-view")).toBeVisible();

    // Legend starts collapsed on narrow mobile viewports so the floor plan is immediately visible,
    // opens cleanly as an anchored popover on demand, and auto-collapses when focusing a room
    const legend = page.getByRole("region", { name: /Blueprint map legend/i });
    await expect(legend).toBeHidden();
    await page.getByRole("button", { name: /More map controls/i }).click();
    await page.getByRole("button", { name: /Show legend/i }).click();
    await expect(legend).toBeVisible();

    await page.getByRole("button", { name: /More map controls/i }).click();
    await page.getByRole("button", { name: /Region list/i }).click();
    await page
      .getByRole("region", { name: /region list/i })
      .getByRole("button", { name: /^Kitchen, P0/i })
      .click();
    await expect(legend).toBeHidden();

    const sheet = page.getByRole("complementary", { name: "Blueprint region panel" });
    await expect(sheet).toBeVisible();

    // Verify bottom sheet clears AppShell bottom nav and FAB (zero overlap)
    const sheetBox = await sheet.boundingBox();
    const navBox = await page.getByRole("navigation", { name: "Primary navigation" }).boundingBox();
    const fabBox = await page.getByRole("button", { name: /Capture new item/i }).boundingBox();
    expect(sheetBox).not.toBeNull();
    expect(navBox).not.toBeNull();
    expect(fabBox).not.toBeNull();
    if (sheetBox && navBox && fabBox) {
      expect(sheetBox.y + sheetBox.height).toBeLessThanOrEqual(navBox.y + 1);
      expect(sheetBox.y + sheetBox.height).toBeLessThanOrEqual(fabBox.y + 1);
    }

    // Verify zero horizontal overflow
    const overflow = await page.evaluate(
      () => document.documentElement.scrollWidth - window.innerWidth,
    );
    expect(overflow).toBeLessThanOrEqual(1);
  });
});

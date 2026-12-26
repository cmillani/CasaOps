import { mkdirSync } from "node:fs";
import { join } from "node:path";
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
): Promise<void> {
  await page.setViewportSize({ width: viewport.width, height: viewport.height });
  await page.emulateMedia({ colorScheme: theme });
  await page.goto("/");

  if (loadSampleHousehold) {
    const loadSampleButton = page.getByRole("button", { name: /Load Sample Household/i });
    await loadSampleButton.waitFor({ state: "visible" });
    await loadSampleButton.click();
    await page.getByRole("tablist").waitFor({ state: "visible" });
  }
}

for (const scenario of UI_AUDIT_SCENARIOS) {
  test.describe(`UI Invariants: ${scenario.label}`, () => {
    test.use({ serviceWorkers: "block" });

    for (const viewport of AUDIT_VIEWPORTS) {
      for (const theme of AUDIT_THEMES) {
        const matrixKey = `${viewport.id}:${theme}`;

        test(`[${matrixKey}] maintains zero horizontal overflow`, async ({ page }) => {
          await bootScenario(page, viewport, theme, scenario.loadSampleHousehold);
          await scenario.navigate(page, viewport.id);
          await maybeSaveEvidence(page, `${scenario.id}-${viewport.id}-${theme}.png`);

          const overflow = await page.evaluate(() => ({
            scrollWidth: document.documentElement.scrollWidth,
            clientWidth: document.documentElement.clientWidth,
          }));

          expect(
            overflow.scrollWidth,
            `Horizontal overflow on ${scenario.id} (${matrixKey}): scrollWidth=${overflow.scrollWidth} > clientWidth=${overflow.clientWidth}`,
          ).toBeLessThanOrEqual(overflow.clientWidth);
        });

        test(`[${matrixKey}] passes WCAG AA color-contrast (axe-core)`, async ({ page }) => {
          if (scenario.knownContrastFailureKeys?.includes(matrixKey)) {
            test.fail(true, `Pre-existing contrast violation tracked in Issue #77 (${matrixKey})`);
          }

          await bootScenario(page, viewport, theme, scenario.loadSampleHousehold);
          await scenario.navigate(page, viewport.id);

          const axeResults = await new AxeBuilder({ page }).withRules(["color-contrast"]).analyze();

          const summary = axeResults.violations.flatMap((violation) =>
            violation.nodes.map(
              (node) => `${node.target.join(" ")}: ${node.failureSummary ?? violation.help}`,
            ),
          );

          expect(
            summary,
            `WCAG AA color-contrast violations on ${scenario.id} (${matrixKey}):\n${summary.join("\n")}`,
          ).toEqual([]);
        });

        if (scenario.hasSegmentedTablist) {
          test(`[${matrixKey}] keeps uniform sibling tab heights in [role="tablist"]`, async ({
            page,
          }) => {
            if (scenario.knownTabHeightFailureKeys?.includes(matrixKey)) {
              test.fail(
                true,
                `Pre-existing Focus tablist uneven height tracked in Issue #77 (${matrixKey})`,
              );
            }

            await bootScenario(page, viewport, theme, scenario.loadSampleHousehold);
            await scenario.navigate(page, viewport.id);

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

            expect(tablistMeasurements.length).toBeGreaterThan(0);
            for (const group of tablistMeasurements) {
              expect(group.tabs.length).toBeGreaterThanOrEqual(2);
              const heights = group.tabs.map((tab) => tab.height);
              const delta = Math.max(...heights) - Math.min(...heights);
              expect(
                delta,
                `Uneven sibling tab heights in tablist #${group.index} (${matrixKey}): ${JSON.stringify(group.tabs)}`,
              ).toBeLessThanOrEqual(1);
            }
          });
        }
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
        test.fail(
          true,
          `Pre-existing PwaUpdateBanner occlusion / missing z-index & mobile chrome clearance tracked in Issue #77 (${matrixKey})`,
        );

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

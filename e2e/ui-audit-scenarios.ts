import { expect, type Page } from "@playwright/test";

export type AuditViewportId = "mobile" | "desktop";
export type AuditTheme = "light" | "dark";

export interface AuditViewport {
  readonly id: AuditViewportId;
  readonly width: number;
  readonly height: number;
}

export interface UiAuditScenario {
  readonly id: string;
  readonly label: string;
  /** Whether to load the synthetic Sample Household stress fixture before navigating. */
  readonly loadSampleHousehold: boolean;
  /** Navigates the page to the scenario's target view/segment/state and awaits its landmark. */
  readonly navigate: (page: Page, viewport: AuditViewportId) => Promise<void>;
  /** Whether this view renders a segmented `[role="tablist"]` that must maintain equal tab heights. */
  readonly hasSegmentedTablist?: boolean;
  /**
   * Temporary pre-existing defect keys tracked in Issue #77 (`${viewport}:${theme}`).
   * Must be empty for all newly added scenarios; Issue #77 removes every legacy entry.
   */
  readonly knownContrastFailureKeys?: readonly string[];
  readonly knownTabHeightFailureKeys?: readonly string[];
}

export const AUDIT_VIEWPORTS: readonly AuditViewport[] = [
  { id: "mobile", width: 360, height: 800 },
  { id: "desktop", width: 1280, height: 800 },
];

export const AUDIT_THEMES: readonly AuditTheme[] = ["light", "dark"];

/**
 * Declarative registry of CasaOps UI views and states audited by `e2e/ui-invariants.spec.ts`.
 *
 * Contract (docs/design-system.md Section 5.2):
 * Every new primary view, segment/tab, or fixed overlay MUST register its populated stress state
 * here so real-browser WCAG contrast, geometry, and non-occlusion invariants cover it in CI.
 */
export const UI_AUDIT_SCENARIOS: readonly UiAuditScenario[] = [
  {
    id: "focus-do-now",
    label: "Focus — Do Now (Sample Household)",
    loadSampleHousehold: true,
    hasSegmentedTablist: true,
    knownContrastFailureKeys: ["mobile:dark", "desktop:light", "desktop:dark"],
    knownTabHeightFailureKeys: ["mobile:light", "mobile:dark"],
    navigate: async (page) => {
      const tab = page.getByRole("tab", { name: /Do Now/i });
      await tab.click();
      await expect(tab).toHaveAttribute("aria-selected", "true");
    },
  },
  {
    id: "focus-waiting",
    label: "Focus — Waiting (Sample Household)",
    loadSampleHousehold: true,
    hasSegmentedTablist: true,
    knownContrastFailureKeys: ["mobile:dark", "desktop:light", "desktop:dark"],
    knownTabHeightFailureKeys: ["mobile:light", "mobile:dark"],
    navigate: async (page) => {
      const tab = page.getByRole("tab", { name: /Waiting/i });
      await tab.click();
      await expect(tab).toHaveAttribute("aria-selected", "true");
    },
  },
  {
    id: "focus-blocked",
    label: "Focus — Blocked & Parked (Sample Household)",
    loadSampleHousehold: true,
    hasSegmentedTablist: true,
    knownContrastFailureKeys: ["mobile:dark", "desktop:light", "desktop:dark"],
    knownTabHeightFailureKeys: ["mobile:light", "mobile:dark"],
    navigate: async (page) => {
      const tab = page.getByRole("tab", { name: /Blocked/i });
      await tab.click();
      await expect(tab).toHaveAttribute("aria-selected", "true");
    },
  },
  {
    id: "explore-spaces",
    label: "Explore — Spaces (Sample Household)",
    loadSampleHousehold: true,
    knownContrastFailureKeys: ["mobile:light", "desktop:light"],
    navigate: async (page) => {
      await page.getByRole("button", { name: /^Explore$/i }).click();
      await expect(page.getByRole("heading", { name: /^Spaces$/i })).toBeVisible();
    },
  },
  {
    id: "graph-view",
    label: "Graph — Lineage / Canvas (Sample Household)",
    loadSampleHousehold: true,
    knownContrastFailureKeys: ["desktop:light", "desktop:dark"],
    navigate: async (page, viewport) => {
      await page.getByRole("button", { name: /^Graph$/i }).click();
      await expect(page.getByRole("button", { name: /^Graph$/i })).toHaveAttribute(
        "aria-current",
        "page",
      );
      if (viewport === "desktop") {
        await expect(page.getByText(/Loading dependency map/i)).toBeHidden();
        await expect(page.locator(".react-flow")).toBeVisible();
      } else {
        await expect(page.locator("h2").first()).toBeVisible();
      }
    },
  },
];

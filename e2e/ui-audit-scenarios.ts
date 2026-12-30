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
  /** Optional hook executed before `page.goto("/")` (e.g., to inject localhost-only E2E harnesses). */
  readonly beforeGoto?: (page: Page, viewport: AuditViewportId) => Promise<void>;
  /** Navigates the page to the scenario's target view/segment/state and awaits its landmark. */
  readonly navigate: (page: Page, viewport: AuditViewportId) => Promise<void>;
  /** Whether this view renders a segmented `[role="tablist"]` that must maintain equal tab heights. */
  readonly hasSegmentedTablist?: boolean;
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
    navigate: async (page) => {
      await page.getByRole("button", { name: /^Explore$/i }).click();
      await expect(page.getByRole("heading", { name: /^Spaces$/i })).toBeVisible();
    },
  },
  {
    id: "graph-view",
    label: "Graph — Lineage / Canvas (Sample Household)",
    loadSampleHousehold: true,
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
  {
    id: "sync-data-menu-open",
    label: "Cloud Sync — Data & Sync Popover (Offline Pending + 80% Size Warning)",
    loadSampleHousehold: false,
    beforeGoto: async (page) => {
      await page.addInitScript(() => {
        (
          window as Window & { __CASAOPS_E2E_SYNC_SCENARIO__?: string }
        ).__CASAOPS_E2E_SYNC_SCENARIO__ = "offline_pending_warning";
      });
    },
    navigate: async (page) => {
      // Wait for initial pull of the populated Sample Household from the fake sync harness
      await page.getByRole("tablist", { name: /Focus queues/i }).waitFor({ state: "visible" });

      // Trigger one local edit via Quick Capture so SyncCoordinator pushes and hits OFFLINE
      await page.getByRole("button", { name: /^Capture( new item)?$/i }).click();
      const captureDialog = page.getByRole("dialog", { name: /Quick Capture/i });
      await expect(captureDialog).toBeVisible();
      await captureDialog.getByLabel(/^Title/i).fill("Check Utility Meter Photo");
      await captureDialog.getByRole("button", { name: /^Save$/i }).click();
      await expect(captureDialog).toBeHidden();

      // Dismiss transient RefinementBar so it does not overlap the dropdown menu
      const refinementToast = page
        .locator('[role="status"]')
        .filter({ hasText: /Added "Check Utility Meter Photo"/i });
      if (await refinementToast.isVisible()) {
        await refinementToast.getByRole("button", { name: /^Dismiss$/i }).click();
        await expect(refinementToast).toBeHidden();
      }

      // Wait for Saved Offline header trigger and open Data & Sync popover
      const syncTrigger = page.getByRole("button", { name: /Saved offline/i });
      await expect(syncTrigger).toBeVisible({ timeout: 5_000 });
      await syncTrigger.click();

      const popover = page.getByRole("dialog", { name: /Data and Sync/i });
      await expect(popover).toBeVisible();
      await expect(popover.getByText(/North House/i)).toBeVisible();
      await expect(popover.getByText(/80% of the cloud sync size limit/i)).toBeVisible();
    },
  },
  {
    id: "sync-conflict-modal",
    label: "Cloud Sync — Conflict Review Modal (Two Versions Found)",
    loadSampleHousehold: false,
    beforeGoto: async (page) => {
      await page.addInitScript(() => {
        (
          window as Window & { __CASAOPS_E2E_SYNC_SCENARIO__?: string }
        ).__CASAOPS_E2E_SYNC_SCENARIO__ = "conflict_modal";
      });
    },
    navigate: async (page) => {
      // Wait for initial pull of rev 2 Sample Household from the fake sync harness
      await page.getByRole("tablist", { name: /Focus queues/i }).waitFor({ state: "visible" });
      await expect(page.getByRole("button", { name: /Cloud sync up to date/i })).toBeVisible({
        timeout: 5_000,
      });

      // Create one local synthetic task -> debounced push hits REMOTE_CONFLICT against Sam's rev 3
      await page.getByRole("button", { name: /^Capture( new item)?$/i }).click();
      const captureDialog = page.getByRole("dialog", { name: /Quick Capture/i });
      await expect(captureDialog).toBeVisible();
      await captureDialog.getByLabel(/^Title/i).fill("Measure Attic Hatch Opening");
      await captureDialog.getByRole("button", { name: /^Save$/i }).click();
      await expect(captureDialog).toBeHidden();

      const conflictDialog = page.getByRole("dialog", { name: /Two Versions Found/i });
      await expect(conflictDialog).toBeVisible({ timeout: 5_000 });
      await expect(conflictDialog.getByRole("heading", { name: /^This Device$/i })).toBeVisible();
      await expect(conflictDialog.getByRole("heading", { name: /Cloud Household/i })).toBeVisible();
      await expect(conflictDialog.getByText(/Confirm Roof Flashing Quote/i)).toBeVisible();
      await expect(conflictDialog.getByText(/Measure Attic Hatch Opening/i)).toBeVisible();
    },
  },
  {
    id: "storage-recovery-timeout",
    label: "Storage Recovery — Local Storage Not Responding (Silent IndexedDB Open Hang)",
    loadSampleHousehold: false,
    beforeGoto: async (page) => {
      await page.addInitScript(() => {
        const originalOpen = indexedDB.open.bind(indexedDB);
        let intercepted = false;
        indexedDB.open = ((name: string, version?: number) => {
          if (name === "casaops" && !intercepted) {
            intercepted = true;
            const target = new EventTarget() as unknown as IDBOpenDBRequest;
            Object.defineProperties(target, {
              onblocked: { value: null, writable: true, configurable: true },
              onsuccess: { value: null, writable: true, configurable: true },
              onerror: { value: null, writable: true, configurable: true },
              onupgradeneeded: { value: null, writable: true, configurable: true },
              readyState: { value: "pending", configurable: true },
              error: { value: null, configurable: true },
              result: { value: undefined, configurable: true },
              transaction: { value: null, configurable: true },
            });
            return target;
          }
          return version === undefined ? originalOpen(name) : originalOpen(name, version);
        }) as typeof indexedDB.open;
      });
    },
    navigate: async (page) => {
      const heading = page.getByRole("heading", { name: /Local Storage Not Responding/i });
      await expect(heading).toBeVisible({ timeout: 10_000 });
      const diagToggle = page.getByRole("button", { name: /Diagnostic details/i });
      await diagToggle.click();
      await expect(page.getByText(/STORAGE_TIMEOUT/i)).toBeVisible();
    },
  },
  {
    id: "multi-select-picker-staged",
    label: "Multi-Select Picker — Staged Selections & Confirm Footer (Blocked By)",
    loadSampleHousehold: true,
    navigate: async (page) => {
      // Open Kitchen Island Pendant Lighting (unblocked deliverable in Do Now)
      await page.getByText("Kitchen Island Pendant Lighting").first().click();
      const drawer = page.getByRole("dialog", {
        name: /Kitchen Island Pendant Lighting/i,
      });
      await expect(drawer).toBeVisible();

      // Open Blocked By multi-select picker
      const blockedByHeading = drawer.getByRole("heading", { name: /^Blocked By$/i });
      const blockedBySection = blockedByHeading.locator("xpath=ancestor::section[1]");
      await blockedBySection.getByRole("button", { name: /\+ Link/i }).click();

      const pickerDialog = page.getByRole("dialog", { name: /Link prerequisite \(Blocked By\)/i });
      await expect(pickerDialog).toBeVisible();

      // Stage two prerequisites locally so sticky confirm CTA + blocking impact preview are rendered
      await pickerDialog.getByRole("button", { name: /Permit Review Window Open/i }).click();
      await pickerDialog.getByRole("button", { name: /City Rough-In Inspection Window/i }).click();
      await expect(pickerDialog.getByRole("button", { name: /^Link 2 items$/i })).toBeVisible();
    },
  },
  {
    id: "sync-initial-loading",
    label: "Cloud Sync — Initial Household Loading Card (Suppressed Header Motion)",
    loadSampleHousehold: false,
    beforeGoto: async (page) => {
      await page.addInitScript(() => {
        (
          window as Window & { __CASAOPS_E2E_SYNC_SCENARIO__?: string }
        ).__CASAOPS_E2E_SYNC_SCENARIO__ = "initial_pull_loading";
      });
    },
    navigate: async (page) => {
      await expect(page.getByRole("heading", { name: /^Loading your household$/i })).toBeVisible({
        timeout: 5_000,
      });
      await expect(page.getByText(/Downloading your household…/i)).toBeVisible();
      await expect(page.locator('header [data-variant="hairline"]')).toHaveCount(0);
    },
  },
  {
    id: "sync-active-header",
    label: "Cloud Sync — Active Upload Header Hairline & Data & Sync Popover",
    loadSampleHousehold: false,
    beforeGoto: async (page) => {
      await page.addInitScript(() => {
        (
          window as Window & { __CASAOPS_E2E_SYNC_SCENARIO__?: string }
        ).__CASAOPS_E2E_SYNC_SCENARIO__ = "active_sync_uploading";
      });
    },
    navigate: async (page) => {
      await page.getByRole("tablist", { name: "Focus queues" }).waitFor({ state: "visible" });
      await expect(page.getByRole("button", { name: /Cloud sync up to date/i })).toBeVisible({
        timeout: 5_000,
      });

      // Trigger one local edit via Quick Capture so SyncCoordinator enters uploading_household
      await page.getByRole("button", { name: /^Capture( new item)?$/i }).click();
      const captureDialog = page.getByRole("dialog", { name: /Quick Capture/i });
      await expect(captureDialog).toBeVisible();
      await captureDialog.getByLabel(/^Title/i).fill("Inspect Sump Pump Valve");
      await captureDialog.getByRole("button", { name: /^Save$/i }).click();
      await expect(captureDialog).toBeHidden();

      // Dismiss transient RefinementBar so it does not overlap the dropdown menu
      const refinementToast = page
        .locator('[role="status"]')
        .filter({ hasText: /Added "Inspect Sump Pump Valve"/i });
      if (await refinementToast.isVisible()) {
        await refinementToast.getByRole("button", { name: /^Dismiss$/i }).click();
        await expect(refinementToast).toBeHidden();
      }

      const hairline = page.locator('header [data-variant="hairline"]');
      await expect(hairline).toBeVisible({ timeout: 5_000 });

      const activeTrigger = page.getByRole("button", {
        name: /Uploading household changes|Syncing household/i,
      });
      await expect(activeTrigger).toBeVisible({ timeout: 5_000 });
      await activeTrigger.click();

      const popover = page.getByRole("dialog", { name: /Data and Sync/i });
      await expect(popover).toBeVisible();
      await expect(popover.getByText(/Uploading household changes…/i)).toBeVisible();
    },
  },
  {
    id: "import-backup-progress",
    label: "Import Backup — Active Cloud Upload Progress State",
    loadSampleHousehold: false,
    beforeGoto: async (page) => {
      await page.addInitScript(() => {
        (
          window as Window & { __CASAOPS_E2E_SYNC_SCENARIO__?: string }
        ).__CASAOPS_E2E_SYNC_SCENARIO__ = "active_sync_uploading";
      });
    },
    navigate: async (page) => {
      await page.getByRole("tablist", { name: "Focus queues" }).waitFor({ state: "visible" });
      const syncTrigger = page.getByRole("button", { name: /Cloud sync up to date/i });
      await expect(syncTrigger).toBeVisible({ timeout: 5_000 });
      await syncTrigger.click();

      const popover = page.getByRole("dialog", { name: /Data and Sync/i });
      await expect(popover).toBeVisible();
      await popover.getByRole("button", { name: /Import Backup File/i }).click();

      const importDialog = page.getByRole("dialog", { name: /Import Backup File/i });
      await expect(importDialog).toBeVisible();

      const syntheticBackup = JSON.stringify({
        schema_version: 1,
        exported_at: "2026-04-09T12:00:00.000Z",
        payload: {
          spaces: {
            sp_audit_1: {
              id: "sp_audit_1",
              title: "Utility Closet",
              description: "Synthetic backup room",
              parent_id: null,
              created_at: "2026-04-09T12:00:00.000Z",
              updated_at: "2026-04-09T12:00:00.000Z",
            },
          },
          gates: {},
          deliverables: {},
          tasks: {
            tk_audit_1: {
              id: "tk_audit_1",
              title: "Replace Air Handler Filter",
              status: "todo",
              priority: "P1",
              execution_type: "diy",
              ball_in_court: "me",
              parent_id: null,
              follow_up_date: null,
              description: "Synthetic imported task",
              created_at: "2026-04-09T12:00:00.000Z",
              updated_at: "2026-04-09T12:00:00.000Z",
            },
          },
          bundles: {},
          contacts: {},
          edges: {
            depends_on: [],
            fulfills: [],
            advances: [],
            in_space: [{ entity_id: "tk_audit_1", space_id: "sp_audit_1" }],
            in_bundle: [],
            has_contact: [],
          },
          timeline: [],
          reference_specs: [],
          cancellation_reviews: [],
        },
      });

      await importDialog.getByLabel(/Paste backup JSON/i).fill(syntheticBackup);
      await importDialog.getByRole("button", { name: /Validate Backup/i }).click();

      const importSyncButton = importDialog.getByRole("button", {
        name: /Import & Sync to All Devices/i,
      });
      await expect(importSyncButton).toBeVisible({ timeout: 5_000 });

      const safetyCopyCheckbox = importDialog.getByRole("checkbox", {
        name: /Download current device backup before replacing/i,
      });
      if (await safetyCopyCheckbox.isChecked()) {
        await safetyCopyCheckbox.uncheck();
      }

      await importSyncButton.click();

      await expect(
        importDialog.getByText(/Saved on this device — uploading household to Cloud Sync…/i),
      ).toBeVisible({ timeout: 5_000 });
      await expect(
        importDialog.getByRole("button", { name: /Continue in Background/i }),
      ).toBeVisible();
    },
  },
  {
    id: "blueprint-map-overview",
    label: "Blueprint Map — Overview (Populated Ground Floor)",
    loadSampleHousehold: true,
    navigate: async (page) => {
      await page.getByRole("button", { name: /^Explore$/i }).click();
      const modeTabs = page.getByRole("tablist", { name: "Spaces view mode" });
      await modeTabs.getByRole("tab", { name: "Map" }).click();
      await expect(page.getByTestId("blueprint-map-view")).toBeVisible();
      await expect(page.getByRole("button", { name: /Kitchen,/i })).toBeVisible();
    },
  },
  {
    id: "blueprint-map-room-focus",
    label: "Blueprint Map — Room Focus (Kitchen + Panel/Sheet)",
    loadSampleHousehold: true,
    navigate: async (page) => {
      await page.getByRole("button", { name: /^Explore$/i }).click();
      const modeTabs = page.getByRole("tablist", { name: "Spaces view mode" });
      await modeTabs.getByRole("tab", { name: "Map" }).click();
      await expect(page.getByTestId("blueprint-map-view")).toBeVisible();
      const kitchen = page.getByRole("button", { name: /Kitchen,/i });
      await kitchen.click();
      const sheet = page.getByRole("complementary", { name: "Blueprint region panel" });
      await expect(sheet).toBeVisible();
      await expect
        .poll(async () => {
          const regionBox = await kitchen.boundingBox();
          const sheetBox = await sheet.boundingBox();
          if (regionBox === null || sheetBox === null) return false;
          // On desktop the side panel sits to the right; on mobile it sits below.
          if (sheetBox.x > regionBox.x + regionBox.width - 8) return true;
          return regionBox.y + regionBox.height <= sheetBox.y + 4;
        })
        .toBe(true);
    },
  },
  {
    id: "blueprint-map-component-focus",
    label: "Blueprint Map — Component Focus (Fridge + Targeting Work)",
    loadSampleHousehold: true,
    navigate: async (page) => {
      await page.evaluate(() => {
        window.location.hash =
          "#/explore/space/map?floor=sample_floor_ground&focus=sample_region_fridge";
      });
      await expect(page.getByTestId("blueprint-map-view")).toBeVisible();
      await expect(
        page.getByRole("complementary", { name: "Blueprint region panel" }),
      ).toBeVisible();
    },
  },
  {
    id: "blueprint-map-edit-mode",
    label: "Blueprint Map — Edit Mode (Polygon Handles & Draw Tools)",
    loadSampleHousehold: true,
    navigate: async (page) => {
      await page.getByRole("button", { name: /^Explore$/i }).click();
      const modeTabs = page.getByRole("tablist", { name: "Spaces view mode" });
      await modeTabs.getByRole("tab", { name: "Map" }).click();
      await expect(page.getByTestId("blueprint-map-view")).toBeVisible();
      const mapModes = page.getByRole("tablist", { name: "Map mode" });
      await mapModes.getByRole("tab", { name: "Edit" }).click();
      await expect(page.getByRole("button", { name: /Draw room/i })).toBeVisible();
    },
  },
  {
    id: "blueprint-map-review-queue",
    label: "Blueprint Map — Review Queue Open",
    loadSampleHousehold: true,
    navigate: async (page, viewport) => {
      await page.getByRole("button", { name: /^Explore$/i }).click();
      const modeTabs = page.getByRole("tablist", { name: "Spaces view mode" });
      await modeTabs.getByRole("tab", { name: "Map" }).click();
      await expect(page.getByTestId("blueprint-map-view")).toBeVisible();
      if (viewport === "desktop") {
        await page.getByRole("button", { name: /Review queue/i }).click();
      } else {
        await page.getByRole("button", { name: /More map controls/i }).click();
        await page.getByRole("button", { name: /Review \(/i }).click();
      }
      await expect(page.getByRole("region", { name: /Review queue/i })).toBeVisible();
    },
  },
  {
    id: "blueprint-map-link-pick-mode",
    label: "Blueprint Map — Link on Map Pick Mode",
    loadSampleHousehold: true,
    navigate: async (page) => {
      await page.evaluate(() => {
        window.location.hash = "#/explore/tasks?inspect=sample_task_label_breaker_panel";
      });
      const linkBtn = page.getByRole("button", { name: /^Link on map$/i });
      await expect(linkBtn).toBeVisible();
      await linkBtn.click();
      await expect(page.getByTestId("blueprint-map-view")).toBeVisible();
      await expect(page.getByRole("region", { name: /Link on map mode/i })).toBeVisible();
    },
  },
  {
    id: "blueprint-map-add-work-sheet",
    label: "Blueprint Map — Fixture Add Work Sheet (Quick Capture)",
    loadSampleHousehold: true,
    navigate: async (page) => {
      await page.evaluate(() => {
        window.location.hash =
          "#/explore/space/map?floor=sample_floor_ground&focus=sample_region_fridge";
      });
      const panel = page.getByRole("complementary", { name: "Blueprint region panel" });
      await expect(panel).toBeVisible();
      await panel.getByRole("button", { name: /\+ Add work/i }).click();
      await expect(page.getByRole("dialog", { name: /Add work on Fridge/i })).toBeVisible();
      await expect(page.getByText(/Tracked under:/i)).toBeVisible();
    },
  },
  {
    id: "blueprint-map-import-modal",
    label: "Blueprint Map — Add Floor Plan Modal",
    loadSampleHousehold: true,
    navigate: async (page) => {
      await page.getByRole("button", { name: /^Explore$/i }).click();
      const modeTabs = page.getByRole("tablist", { name: "Spaces view mode" });
      await modeTabs.getByRole("tab", { name: "Map" }).click();
      await expect(page.getByTestId("blueprint-map-view")).toBeVisible();
      await page.getByRole("button", { name: /Ground floor/i }).click();
      await page.getByRole("menuitem", { name: /Add floor/i }).click();
      await expect(page.getByRole("dialog")).toBeVisible();
    },
  },
  {
    id: "blueprint-map-image-missing",
    label: "Blueprint Map — Missing Plan Image Placeholder",
    loadSampleHousehold: true,
    navigate: async (page) => {
      await page.getByRole("button", { name: /^Explore$/i }).click();
      // Delete the ground floor media entry in IndexedDB to exercise the missing-image placeholder
      await page.evaluate(async () => {
        await new Promise<void>((resolve, reject) => {
          const req = indexedDB.open("casaops");
          req.onerror = () => reject(req.error);
          req.onsuccess = () => {
            const db = req.result;
            const tx = db.transaction("media", "readwrite");
            tx.objectStore("media").delete("sample_media_ground_floor");
            tx.oncomplete = () => {
              db.close();
              resolve();
            };
            tx.onerror = () => {
              db.close();
              reject(tx.error);
            };
          };
        });
      });
      const modeTabs = page.getByRole("tablist", { name: "Spaces view mode" });
      await modeTabs.getByRole("tab", { name: "Map" }).click();
      await expect(page.getByTestId("blueprint-map-view")).toBeVisible();
      await expect(page.getByText(/Plan image missing/i)).toBeVisible();
    },
  },
  {
    id: "focus-calendar",
    label: "Focus — Calendar (Sample Household 7-Day Strip + Clash + Further Ahead)",
    loadSampleHousehold: true,
    hasSegmentedTablist: true,
    navigate: async (page) => {
      const calendarTab = page.getByRole("tab", { name: /^Calendar/i });
      await calendarTab.click();
      await expect(calendarTab).toHaveAttribute("aria-selected", "true");
      await expect(page.getByRole("region", { name: /^Overdue$/i })).toBeVisible();
      await expect(page.getByRole("complementary", { name: /^Further ahead$/i })).toBeVisible();
      await expect(page.getByText(/Blocked by City Rough-In Inspection Window/i)).toBeVisible();
    },
  },
  {
    id: "focus-calendar-reminders-popover",
    label: "Focus — Calendar with Reminder Settings Open",
    loadSampleHousehold: true,
    hasSegmentedTablist: true,
    navigate: async (page) => {
      const calendarTab = page.getByRole("tab", { name: /^Calendar/i });
      await calendarTab.click();
      await expect(calendarTab).toHaveAttribute("aria-selected", "true");
      await page
        .getByRole("region", { name: /^Calendar$/i })
        .getByRole("button", { name: /Reminder settings/i })
        .click();
      await expect(page.getByRole("dialog", { name: /Reminder settings/i })).toBeVisible();
    },
  },
  {
    id: "focus-calendar-reschedule-popover",
    label: "Focus — Calendar with Inline Reschedule Open on Conflicted Task",
    loadSampleHousehold: true,
    hasSegmentedTablist: true,
    navigate: async (page) => {
      const calendarTab = page.getByRole("tab", { name: /^Calendar/i });
      await calendarTab.click();
      await expect(calendarTab).toHaveAttribute("aria-selected", "true");
      const rescheduleBtn = page.getByRole("button", {
        name: /Reschedule Install kitchen backsplash tile/i,
      });
      await rescheduleBtn.scrollIntoViewIfNeeded();
      await rescheduleBtn.click();
      const rescheduleDialog = page.getByRole("dialog", { name: /^Reschedule$/i });
      await expect(rescheduleDialog).toBeVisible();
      await expect(
        rescheduleDialog.getByRole("button", { name: /Move to unlock date/i }),
      ).toBeVisible();
    },
  },
  {
    id: "focus-routines",
    label: "Focus — Routines (Sample Household Due, Coming Up, Waiting on Renovation & Paused)",
    loadSampleHousehold: true,
    hasSegmentedTablist: true,
    navigate: async (page) => {
      const routinesTab = page.getByRole("tab", { name: /^Routines$/i });
      await routinesTab.click();
      await expect(routinesTab).toHaveAttribute("aria-selected", "true");
      await expect(page.getByRole("region", { name: /^Due & Overdue$/i })).toBeVisible();
      await expect(page.getByText("Replace Fridge Water Filter")).toBeVisible();
      await expect(page.getByText("Test Kitchen GFCI Outlets")).toBeVisible();
      await expect(page.getByText("Inspect Double Vanity Caulking")).toBeVisible();
      await expect(page.getByRole("button", { name: /Paused \(1\)/i })).toBeVisible();
    },
  },
  {
    id: "focus-routines-recurrence-picker",
    label: "Focus — Routines with RecurrencePicker Open (Fixed-Schedule Weekly Builder)",
    loadSampleHousehold: true,
    navigate: async (page) => {
      await page.getByRole("tab", { name: /^Routines$/i }).click();
      await page.getByRole("button", { name: /^New Routine$/i }).click();
      const captureDialog = page.getByRole("dialog", { name: /^New Routine$/i });
      await expect(captureDialog).toBeVisible();
      await captureDialog.getByRole("button", { name: /Repeat/i }).click();
      await captureDialog.getByRole("button", { name: /Weekly \(after done\)/i }).click();
      await captureDialog.getByRole("button", { name: /On a fixed schedule/i }).click();
      await expect(captureDialog.getByRole("button", { name: /^Mon$/i })).toBeVisible();
      await expect(captureDialog.getByRole("button", { name: /^Sun$/i })).toBeVisible();
    },
  },
  {
    id: "task-detail-recurring-history",
    label: "Task Detail — Recurring Task Schedule, Fixture Link & Maintenance History",
    loadSampleHousehold: true,
    navigate: async (page) => {
      await page.getByRole("tab", { name: /^Routines$/i }).click();
      await page.getByText("Replace Fridge Water Filter").first().click();
      const drawer = page.getByRole("dialog", { name: /Replace Fridge Water Filter/i });
      await expect(drawer).toBeVisible();
      await expect(drawer.getByRole("button", { name: /Mark done/i }).first()).toBeVisible();
      await expect(
        drawer.getByText("Replaced cartridge and flushed line", { exact: true }),
      ).toBeVisible();
      await expect(drawer.getByRole("button", { name: /Edit note/i }).first()).toBeVisible();
      await expect(drawer.getByRole("button", { name: /Undo last cycle/i })).toBeVisible();
    },
  },
];

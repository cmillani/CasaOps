import { expect, type Page, test } from "@playwright/test";

interface E2eSyncControlHandle {
  getPendingPushCount(): number;
  settleNextPush(outcome: "synced" | "offline" | "payload_too_large" | "conflict"): boolean;
}

function buildSyntheticBackupJson(): string {
  return JSON.stringify({
    schema_version: 1,
    exported_at: "2026-04-09T12:00:00.000Z",
    payload: {
      spaces: {
        sp_import_1: {
          id: "sp_import_1",
          title: "Mudroom",
          description: "Synthetic imported space",
          parent_id: null,
          created_at: "2026-04-09T12:00:00.000Z",
          updated_at: "2026-04-09T12:00:00.000Z",
        },
      },
      gates: {},
      deliverables: {},
      tasks: {
        tk_import_1: {
          id: "tk_import_1",
          title: "Seal Mudroom Baseboard Trim",
          status: "todo",
          priority: "P1",
          execution_type: "diy",
          ball_in_court: "me",
          parent_id: null,
          follow_up_date: null,
          description: "Synthetic imported task for E2E verification",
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
        in_space: [{ entity_id: "tk_import_1", space_id: "sp_import_1" }],
        in_bundle: [],
        has_contact: [],
      },
      timeline: [],
      reference_specs: [],
      cancellation_reviews: [],
    },
  });
}

async function bootActiveSyncUploading(page: Page, viewport: { width: number; height: number }) {
  await page.setViewportSize(viewport);
  await page.emulateMedia({ colorScheme: "light" });
  await page.addInitScript(() => {
    (window as Window & { __CASAOPS_E2E_SYNC_SCENARIO__?: string }).__CASAOPS_E2E_SYNC_SCENARIO__ =
      "active_sync_uploading";
  });
  await page.goto("/");
  await page.getByRole("tablist", { name: "Focus queues" }).waitFor({ state: "visible" });
  await expect(page.getByRole("button", { name: /Cloud sync up to date/i })).toBeVisible({
    timeout: 5_000,
  });
}

async function triggerPendingUploadViaQuickCapture(page: Page, title: string) {
  await page.getByRole("button", { name: /^Capture( new item)?$/i }).click();
  const captureDialog = page.getByRole("dialog", { name: /Quick Capture/i });
  await expect(captureDialog).toBeVisible();
  await captureDialog.getByLabel(/^Title/i).fill(title);
  await captureDialog.getByRole("button", { name: /^Save$/i }).click();
  await expect(captureDialog).toBeHidden();
  await expect(page.locator('header [data-variant="hairline"]')).toBeVisible({ timeout: 5_000 });
}

test.describe("Progress Indicators & Sync Feedback (Real Browser)", () => {
  test.use({ serviceWorkers: "block" });

  test("reduced-motion renders ~40% partial-segment bar (never 100%) and mobile Cloud + static info badge", async ({
    page,
  }) => {
    await page.emulateMedia({ reducedMotion: "reduce" });
    await bootActiveSyncUploading(page, { width: 360, height: 800 });
    await triggerPendingUploadViaQuickCapture(page, "Check Sump Backup Battery");

    const metrics = await page.evaluate(() => {
      const track = document.querySelector<HTMLElement>('header [data-variant="hairline"]');
      const fill = track?.firstElementChild as HTMLElement | null;
      const trackRect = track?.getBoundingClientRect() ?? null;
      const fillRect = fill?.getBoundingClientRect() ?? null;

      const reducedWrap = document.querySelector<HTMLElement>(
        'header [data-mobile-sync-reduced="true"]',
      );
      const cloudSvg = reducedWrap?.querySelector("svg") ?? null;
      const infoDot = reducedWrap?.querySelector<HTMLElement>('[data-sync-dot="info"]') ?? null;
      const spinnerWrap = document.querySelector<HTMLElement>(
        'header [data-mobile-sync-spinner="true"]',
      );

      return {
        trackWidth: trackRect?.width ?? 0,
        fillWidth: fillRect?.width ?? 0,
        cloudBox: cloudSvg ? cloudSvg.getBoundingClientRect() : null,
        dotBox: infoDot ? infoDot.getBoundingClientRect() : null,
        spinnerDisplay: spinnerWrap ? window.getComputedStyle(spinnerWrap).display : null,
      };
    });

    expect(metrics.trackWidth).toBeGreaterThan(200);
    const ratio = metrics.fillWidth / metrics.trackWidth;
    expect(ratio).toBeGreaterThan(0.2);
    expect(ratio).toBeLessThan(0.65);

    expect(metrics.spinnerDisplay).toBe("none");
    expect(metrics.cloudBox).not.toBeNull();
    expect(metrics.cloudBox?.width ?? 0).toBeGreaterThan(0);
    expect(metrics.cloudBox?.height ?? 0).toBeGreaterThan(0);
    expect(metrics.dotBox).not.toBeNull();
    expect(metrics.dotBox?.width ?? 0).toBeGreaterThan(0);
    expect(metrics.dotBox?.height ?? 0).toBeGreaterThan(0);
  });

  test("mobile 360x800 active sync header keeps exact 52px height, zero overflow, and pointer-events: none hairline", async ({
    page,
  }) => {
    await bootActiveSyncUploading(page, { width: 360, height: 800 });
    await triggerPendingUploadViaQuickCapture(page, "Check Attic Louver Seal");

    const geometry = await page.evaluate(() => {
      const header = document.querySelector<HTMLElement>("header");
      const hairline = document.querySelector<HTMLElement>('header [data-variant="hairline"]');
      return {
        headerHeight: header?.getBoundingClientRect().height ?? 0,
        hairlineHeight: hairline?.getBoundingClientRect().height ?? 0,
        hairlinePointerEvents: hairline ? window.getComputedStyle(hairline).pointerEvents : null,
        scrollWidth: document.documentElement.scrollWidth,
        clientWidth: document.documentElement.clientWidth,
      };
    });

    expect(Math.abs(geometry.headerHeight - 52)).toBeLessThanOrEqual(1);
    expect(geometry.hairlineHeight).toBeGreaterThanOrEqual(2.5);
    expect(geometry.hairlineHeight).toBeLessThanOrEqual(4);
    expect(geometry.hairlinePointerEvents).toBe("none");
    expect(geometry.scrollWidth).toBeLessThanOrEqual(geometry.clientWidth);
  });

  test("staged backup import -> background upload -> offline banner -> Retry Upload -> conflict preserves post-import context across Decide Later", async ({
    page,
  }) => {
    await bootActiveSyncUploading(page, { width: 1280, height: 800 });

    // Open Data & Sync -> Import JSON Backup
    await page.getByRole("button", { name: /Cloud sync up to date/i }).click();
    const popover = page.getByRole("dialog", { name: /Data and Sync/i });
    await expect(popover).toBeVisible();
    await popover.getByRole("button", { name: /Import Backup File/i }).click();

    const importDialog = page.getByRole("dialog", { name: /Import Backup File/i });
    await expect(importDialog).toBeVisible();

    await importDialog.getByLabel(/Paste backup JSON/i).fill(buildSyntheticBackupJson());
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

    // Immediate 0ms saved reassurance + Continue in Background
    await expect(
      importDialog.getByText(/Saved on this device — uploading household to Cloud Sync…/i),
    ).toBeVisible({ timeout: 5_000 });
    const continueButton = importDialog.getByRole("button", { name: /Continue in Background/i });
    await expect(continueButton).toBeVisible();

    // Continue in Background closes the modal while push remains pending
    await continueButton.click();
    await expect(importDialog).toBeHidden();

    await page.waitForFunction(() => {
      const ctrl = (window as Window & { __CASAOPS_E2E_SYNC_CONTROL__?: E2eSyncControlHandle })
        .__CASAOPS_E2E_SYNC_CONTROL__;
      return ctrl !== undefined && ctrl.getPendingPushCount() > 0;
    });

    // Settle backgrounded push as offline -> AppShell banner appears with Retry Upload
    const settledOffline = await page.evaluate(() => {
      const ctrl = (window as Window & { __CASAOPS_E2E_SYNC_CONTROL__?: E2eSyncControlHandle })
        .__CASAOPS_E2E_SYNC_CONTROL__;
      return ctrl?.settleNextPush("offline") ?? false;
    });
    expect(settledOffline).toBe(true);

    const offlineBanner = page
      .locator('[role="alert"]')
      .filter({ hasText: /Household backup saved on this device — Cloud Sync is paused\./i });
    await expect(offlineBanner).toBeVisible({ timeout: 5_000 });

    // Click Retry Upload -> wait for new pending push -> settle as conflict
    await offlineBanner.getByRole("button", { name: /^Retry Upload$/i }).click();
    await page.waitForFunction(() => {
      const ctrl = (window as Window & { __CASAOPS_E2E_SYNC_CONTROL__?: E2eSyncControlHandle })
        .__CASAOPS_E2E_SYNC_CONTROL__;
      return ctrl !== undefined && ctrl.getPendingPushCount() > 0;
    });

    const settledConflict = await page.evaluate(() => {
      const ctrl = (window as Window & { __CASAOPS_E2E_SYNC_CONTROL__?: E2eSyncControlHandle })
        .__CASAOPS_E2E_SYNC_CONTROL__;
      return ctrl?.settleNextPush("conflict") ?? false;
    });
    expect(settledConflict).toBe(true);

    // SyncModal opens with post-import conflict context banner
    const conflictDialog = page.getByRole("dialog", { name: /Two Versions Found/i });
    await expect(conflictDialog).toBeVisible({ timeout: 5_000 });
    await expect(
      conflictDialog.getByText(
        /Your household backup is saved on this device — 'This Device' now holds your imported/i,
      ),
    ).toBeVisible();

    // Click Decide Later -> closes modal, then reopen via Data & Sync -> context STILL preserved!
    await conflictDialog.getByRole("button", { name: /^Decide Later$/i }).click();
    await expect(conflictDialog).toBeHidden();

    const conflictTrigger = page.getByRole("button", {
      name: /Cloud sync — two versions need review/i,
    });
    await expect(conflictTrigger).toBeVisible({ timeout: 5_000 });
    await conflictTrigger.click();

    const reopenPopover = page.getByRole("dialog", { name: /Data and Sync/i });
    await expect(reopenPopover).toBeVisible();
    await reopenPopover.getByRole("button", { name: /Review & Choose/i }).click();

    const reopenedDialog = page.getByRole("dialog", { name: /Two Versions Found/i });
    await expect(reopenedDialog).toBeVisible({ timeout: 5_000 });
    await expect(
      reopenedDialog.getByText(
        /Your household backup is saved on this device — 'This Device' now holds your imported/i,
      ),
    ).toBeVisible();
  });
});

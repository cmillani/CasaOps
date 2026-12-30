import { expect, test } from "@playwright/test";

test.describe("Recurring Maintenance End-to-End Flow (AC-1..AC-9)", () => {
  test.use({ serviceWorkers: "block" });

  test("creates a fixture-linked routine with Already done today + note, keeps Space progress intact, surfaces in Routines & Calendar, and persists across reload", async ({
    page,
  }) => {
    await page.setViewportSize({ width: 1280, height: 800 });
    await page.emulateMedia({ colorScheme: "light" });
    await page.goto("/");

    // 1. Load Sample Household
    const loadSampleBtn = page.getByRole("button", { name: /Load Sample Household/i });
    await expect(loadSampleBtn).toBeVisible();
    await loadSampleBtn.click();
    await expect(page.getByRole("tablist", { name: /Focus queues/i })).toBeVisible();

    // 2. Capture baseline Kitchen renovation progress in Explore -> Spaces
    await page.getByRole("button", { name: /^Explore$/i }).click();
    await expect(page.getByRole("heading", { name: /^Spaces$/i })).toBeVisible();
    const kitchenRowBefore = page.getByRole("listitem", { name: /^Kitchen$/i });
    const progressBefore = await kitchenRowBefore.getByText(/\d+\s*\/\s*\d+\s+done/i).textContent();
    expect(progressBefore).not.toBeNull();

    // 3. Create a recurring routine targeting Fridge fixture with "Already done today?" + note
    await page.getByRole("button", { name: /^Capture( new item)?$/i }).click();
    const captureDialog = page.getByRole("dialog", { name: /Quick Capture/i });
    await expect(captureDialog).toBeVisible();

    await captureDialog.getByLabel(/^Title/i).fill("Clean Fridge Condenser Coils");

    // Link Fixture -> Fridge (multi-select picker with explicit confirm CTA)
    await captureDialog.getByRole("button", { name: /Fixture/i }).click();
    const fixturePicker = page.getByRole("dialog", { name: /Select Fixtures/i });
    await expect(fixturePicker).toBeVisible();
    await fixturePicker
      .getByRole("button", { name: /Fridge/i })
      .first()
      .click();
    await fixturePicker.getByRole("button", { name: /^Link 1 item$/i }).click();
    await expect(fixturePicker).toBeHidden();

    // Set Repeat -> Weekly (after done)
    await captureDialog.getByRole("button", { name: /Repeat/i }).click();
    await captureDialog.getByRole("button", { name: /Weekly \(after done\)/i }).click();
    await captureDialog.getByRole("button", { name: /^Done$/i }).click();

    // Toggle "Already done today?" and add a synthetic completion note
    await captureDialog.getByLabel(/Already done today\?/i).check();
    await captureDialog
      .getByLabel(/Completion note/i)
      .fill("Vacuumed lower grill and wiped condenser coils");

    await captureDialog.getByRole("button", { name: /^Save$/i }).click();
    await expect(captureDialog).toBeHidden();

    // 4. Verify Space renovation progress bar is completely unchanged
    const kitchenRowAfter = page.getByRole("listitem", { name: /^Kitchen$/i });
    const progressAfter = await kitchenRowAfter.getByText(/\d+\s*\/\s*\d+\s+done/i).textContent();
    expect(progressAfter).toBe(progressBefore);

    // 5. Navigate to Focus -> Routines, verify routine + Maintenance History note
    await page.getByRole("button", { name: /^Focus$/i }).click();
    await page.getByRole("tab", { name: /^Routines$/i }).click();
    await expect(page.getByText("Clean Fridge Condenser Coils")).toBeVisible();

    await page.getByText("Clean Fridge Condenser Coils").first().click();
    const drawer = page.getByRole("dialog", { name: /Clean Fridge Condenser Coils/i });
    await expect(drawer).toBeVisible();
    await expect(
      drawer.getByText("Vacuumed lower grill and wiped condenser coils", { exact: true }),
    ).toBeVisible();
    await drawer.getByRole("button", { name: /Close/i }).first().click();
    await expect(drawer).toBeHidden();

    // 6. Navigate to Focus -> Calendar, enable Show completed, verify today's Routine done card & next due date
    await page.getByRole("tab", { name: /^Calendar/i }).click();
    await expect(page.getByRole("region", { name: /^Calendar$/i })).toBeVisible();

    await page.getByRole("button", { name: /^Filter/i }).click();
    await page.getByLabel("Show completed").check();
    await page.getByRole("button", { name: /^Done$/i }).click();

    const todayCompletedCard = page
      .locator("article")
      .filter({ hasText: "Clean Fridge Condenser Coils" })
      .filter({ hasText: "Routine done" });
    await expect(todayCompletedCard.first()).toBeVisible();

    // Advance 7 days so the +7d next due date lands in the visible Calendar window
    await page.getByRole("button", { name: "Next 7 days" }).click();
    const nextDueCard = page
      .locator("article")
      .filter({ hasText: "Clean Fridge Condenser Coils" })
      .filter({ hasText: /Weekly after done/i });
    await expect(nextDueCard.first()).toBeVisible();

    // 7. Reload the page and verify persistence from IndexedDB
    await page.reload();
    await page.getByRole("tab", { name: /^Routines$/i }).click();
    await expect(page.getByText("Clean Fridge Condenser Coils")).toBeVisible();
    await page.getByText("Clean Fridge Condenser Coils").first().click();
    const reloadedDrawer = page.getByRole("dialog", { name: /Clean Fridge Condenser Coils/i });
    await expect(reloadedDrawer).toBeVisible();
    await expect(
      reloadedDrawer.getByText("Vacuumed lower grill and wiped condenser coils", { exact: true }),
    ).toBeVisible();
  });
});

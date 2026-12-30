import { expect, test } from "@playwright/test";

test.describe("Reminders & Calendar End-to-End Flows (#18)", () => {
  test.use({ serviceWorkers: "block" });

  test("[desktop:light] scheduling a blocked task before Gate.unlock_date shows clash pill -> Move after blocker clears clash and persists across reload", async ({
    page,
  }) => {
    await page.setViewportSize({ width: 1280, height: 800 });
    await page.emulateMedia({ colorScheme: "light" });
    await page.goto("/");

    // Boot populated synthetic Sample Household
    await page.getByRole("button", { name: /Load Sample Household/i }).click();
    await page.getByRole("tablist", { name: /Focus queues/i }).waitFor({ state: "visible" });

    // DailyReminderBanner is visible in Queues mode
    const reminderBanner = page.getByRole("region", { name: /Daily reminder summary/i });
    await expect(reminderBanner).toBeVisible();

    // Switch to Calendar via Queues | Calendar mode switcher
    const calendarTab = page.getByRole("tab", { name: /^Calendar/i });
    await calendarTab.click();
    await expect(calendarTab).toHaveAttribute("aria-selected", "true");
    expect(page.url()).toContain("#/focus/calendar");

    // DailyReminderBanner is hidden inside Calendar mode
    await expect(reminderBanner).toBeHidden();

    // 1. Resolve pre-existing Sample Household clash on Install kitchen backsplash tile
    const backsplashClashPill = page.getByRole("button", {
      name: /Blocked by City Rough-In Inspection Window/i,
    });
    await expect(backsplashClashPill).toBeVisible();

    await page.getByRole("button", { name: /Reschedule Install kitchen backsplash tile/i }).click();
    const rescheduleDialog = page.getByRole("dialog", { name: /^Reschedule$/i });
    await expect(rescheduleDialog).toBeVisible();
    await rescheduleDialog.getByRole("button", { name: /Move to unlock date/i }).click();
    await expect(rescheduleDialog).toBeHidden();

    // Off-week confirmation toast includes 1-tap View <Date> jump alongside Undo
    const toast = page
      .locator('[role="status"]')
      .filter({ hasText: /Moved "Install kitchen backsplash tile"/i });
    await expect(toast).toBeVisible();
    await expect(toast.getByRole("button", { name: /^View /i })).toBeVisible();
    await expect(toast.getByRole("button", { name: /^Undo/i })).toBeVisible();

    // Clash pill clears immediately
    await expect(backsplashClashPill).toBeHidden();

    // 2. Schedule a brand-new blocked Task before Gate.unlock_date from a Calendar day column (+)
    const dayAddButtons = page.getByRole("button", { name: /^Schedule task for /i });
    await dayAddButtons.nth(1).click();

    const captureDialog = page.getByRole("dialog", { name: /Quick Capture/i });
    await expect(captureDialog).toBeVisible();
    await captureDialog.getByLabel(/^Title/i).fill("Mount final electrical trim plates");

    // Attach Gate blocker (City Rough-In Inspection Window unlocks at today + 10)
    await captureDialog.getByRole("button", { name: /^Blocked By$/i }).click();
    const blockerSearch = page.getByPlaceholder(/Search items/i);
    await blockerSearch.fill("City Rough-In Inspection Window");
    await page.getByRole("button", { name: /City Rough-In Inspection Window/i }).click();
    await page.getByRole("button", { name: /^Link 1 item$/i }).click();

    await captureDialog.getByRole("button", { name: /^Save$/i }).click();
    await expect(captureDialog).toBeHidden();

    // Clash pill appears on Calendar for the newly scheduled blocked task
    const newClashCard = page
      .locator("article")
      .filter({ hasText: /Mount final electrical trim plates/i });
    await expect(newClashCard).toBeVisible();
    await expect(
      newClashCard.getByText(/Blocked by City Rough-In Inspection Window/i),
    ).toBeVisible();

    // Tap Reschedule -> Move after blocker -> clash clears
    await page
      .getByRole("button", { name: /Reschedule Mount final electrical trim plates/i })
      .click();
    const newRescheduleDialog = page.getByRole("dialog", { name: /^Reschedule$/i });
    await expect(newRescheduleDialog).toBeVisible();
    await newRescheduleDialog.getByRole("button", { name: /Move to unlock date/i }).click();
    await expect(newRescheduleDialog).toBeHidden();

    await expect(page.getByText(/Blocked by City Rough-In Inspection Window/i)).toHaveCount(0);

    // Reload and verify resolution persists across real IndexedDB reload
    await page.reload();
    await expect(page.getByRole("tab", { name: /^Calendar/i })).toHaveAttribute(
      "aria-selected",
      "true",
    );
    await expect(page.getByText(/Blocked by City Rough-In Inspection Window/i)).toHaveCount(0);

    // Jump to Further Ahead and confirm our moved task is present without any clash
    await page.getByRole("button", { name: /^Jump to /i }).click();
    await expect(page.getByText(/Mount final electrical trim plates/i)).toBeVisible();
    await expect(page.getByText(/Blocked by City Rough-In Inspection Window/i)).toHaveCount(0);
  });

  test("[mobile:light] enforces equal Queues|Calendar tab heights, zero overflow, above-the-fold day columns, DailyReminderBanner toggle, and unobstructed ReminderSettings sheet from DataBackupMenu", async ({
    page,
  }) => {
    await page.setViewportSize({ width: 360, height: 800 });
    await page.emulateMedia({ colorScheme: "light" });
    await page.goto("/");

    await page.getByRole("button", { name: /Load Sample Household/i }).click();
    await page.getByRole("tablist", { name: /Focus queues/i }).waitFor({ state: "visible" });

    // DailyReminderBanner visible in Queues
    const reminderBanner = page.getByRole("region", { name: /Daily reminder summary/i });
    await expect(reminderBanner).toBeVisible();

    // Equal tab heights on Queues | Calendar | Routines even with multi-word CalendarToggleBadge on 360px mobile
    const tabHeights = await page.evaluate(() => {
      const modeTablist = document.querySelector('[role="tablist"][aria-label="Focus views"]');
      if (!modeTablist) return null;
      const tabs = Array.from(modeTablist.querySelectorAll('[role="tab"]'));
      return tabs.map((tab) => tab.getBoundingClientRect().height);
    });
    expect(tabHeights).not.toBeNull();
    expect(tabHeights?.length).toBe(3);
    if (tabHeights !== null) {
      const first = tabHeights[0] ?? 0;
      for (const h of tabHeights) {
        expect(Math.abs(first - h)).toBeLessThanOrEqual(1);
      }
    }

    // Switch to Calendar -> DailyReminderBanner hides
    await page.getByRole("tab", { name: /^Calendar/i }).click();
    await expect(reminderBanner).toBeHidden();

    // Zero document horizontal overflow on 360x800
    const overflow = await page.evaluate(() => {
      const vw = document.documentElement.clientWidth;
      const offenders = Array.from(document.querySelectorAll<HTMLElement>("*"))
        .map((el) => ({
          tag: el.tagName,
          cls: typeof el.className === "string" ? el.className : "",
          right: Math.round(el.getBoundingClientRect().right),
          width: Math.round(el.getBoundingClientRect().width),
          scrollW: el.scrollWidth,
          clientW: el.clientWidth,
        }))
        .filter((item) => item.right > vw + 1)
        .slice(0, 12);
      return {
        scrollWidth: document.documentElement.scrollWidth,
        clientWidth: vw,
        offenders,
      };
    });
    expect(
      overflow.scrollWidth,
      `Overflow ${overflow.scrollWidth} > ${overflow.clientWidth}: ${JSON.stringify(overflow.offenders)}`,
    ).toBeLessThanOrEqual(overflow.clientWidth);

    // 7-day jump ribbon and start of Today's day column render above the fold (< 800px)
    const foldMetrics = await page.evaluate(() => {
      const ribbon = document.querySelector('nav[aria-label="7-day jump ribbon"]');
      const firstColumn = document.querySelector('[aria-label*="Today"]');
      return {
        ribbonBottom: ribbon?.getBoundingClientRect().bottom ?? 9999,
        firstColumnTop: firstColumn?.getBoundingClientRect().top ?? 9999,
      };
    });
    expect(foldMetrics.ribbonBottom).toBeLessThan(800);
    expect(foldMetrics.firstColumnTop).toBeLessThan(700);

    // Open Reminder Settings from DataBackupMenu (inside sticky header) -> sheet must sit ABOVE bottomNav & fab!
    await page.getByRole("button", { name: /Backup/i }).click();
    const backupPopover = page.getByRole("dialog", { name: /Data and Backup/i });
    await expect(backupPopover).toBeVisible();
    await backupPopover.getByRole("button", { name: /Reminders/i }).click();

    const reminderDialog = page.getByRole("dialog", { name: /Reminder settings/i });
    await expect(reminderDialog).toBeVisible();

    const hitTestOk = await page.evaluate(() => {
      const dialog = document.querySelector<HTMLElement>('[role="dialog"]');
      if (!dialog) return { ok: false, reason: "Missing dialog" };
      const rect = dialog.getBoundingClientRect();
      const cx = rect.left + rect.width / 2;
      const cy = rect.top + rect.height / 2;
      const topEl = document.elementFromPoint(cx, cy);
      if (!topEl || !dialog.contains(topEl)) {
        return {
          ok: false,
          reason: `Center point occluded by ${topEl?.tagName ?? "null"}`,
        };
      }
      const bottomNav = document.querySelector<HTMLElement>('nav[aria-label="Primary navigation"]');
      const navTop = bottomNav?.getBoundingClientRect().top ?? 800;
      if (rect.bottom > navTop + 1) {
        return {
          ok: false,
          reason: `Sheet bottom (${rect.bottom}) overlaps bottomNav (${navTop})`,
        };
      }
      return { ok: true, reason: "ok" };
    });
    expect(hitTestOk, hitTestOk.reason).toEqual({ ok: true, reason: "ok" });

    // Verify master switch, all 3 category checkboxes, and Test browser alert are 100% unclipped on 360x800 mobile
    const mobileControlsUnclipped = await page.evaluate(() => {
      const dialog = document.querySelector<HTMLElement>('[role="dialog"]');
      if (!dialog) return ["Missing Reminder settings dialog"];
      const dialogRect = dialog.getBoundingClientRect();
      const vw = window.innerWidth;
      const vh = window.innerHeight;
      const failures: string[] = [];
      if (dialogRect.top < 0 || dialogRect.bottom > vh + 1) {
        failures.push(
          `Dialog outside viewport: [${dialogRect.top}, ${dialogRect.bottom}] vs ${vh}`,
        );
      }
      const controls: { label: string; el: HTMLElement | null }[] = [
        { label: "Browser alerts switch", el: dialog.querySelector('[role="switch"]') },
        ...Array.from(
          dialog.querySelectorAll<HTMLElement>('input[type="checkbox"]:not([role="switch"])'),
        ).map((el, idx) => ({ label: `Category checkbox #${idx + 1}`, el })),
        {
          label: "Test browser alert",
          el:
            Array.from(dialog.querySelectorAll<HTMLButtonElement>("button")).find((b) =>
              /Test browser alert/i.test(b.textContent ?? ""),
            ) ?? null,
        },
      ];
      if (controls.length !== 5) {
        failures.push(
          `Expected 5 controls (1 switch + 3 checkboxes + 1 test button), found ${controls.length}`,
        );
      }
      for (const item of controls) {
        if (!item.el) {
          failures.push(`Missing control: ${item.label}`);
          continue;
        }
        const rect = item.el.getBoundingClientRect();
        if (
          rect.top < dialogRect.top - 1 ||
          rect.bottom > dialogRect.bottom + 1 ||
          rect.top < 0 ||
          rect.bottom > vh + 1 ||
          rect.left < 0 ||
          rect.right > vw + 1
        ) {
          failures.push(
            `${item.label} clipped: rect=[${rect.top.toFixed(1)}, ${rect.bottom.toFixed(1)}] dialog=[${dialogRect.top.toFixed(1)}, ${dialogRect.bottom.toFixed(1)}] vh=${vh}`,
          );
        }
      }
      return failures;
    });
    expect(mobileControlsUnclipped).toEqual([]);
  });

  test("[desktop:light] ReminderSettingsPopover renders master toggle, all 3 category checkboxes, and Test browser alert 100% unclipped inside 1280x800 viewport", async ({
    page,
  }) => {
    await page.setViewportSize({ width: 1280, height: 800 });
    await page.emulateMedia({ colorScheme: "light" });
    await page.goto("/");

    await page.getByRole("button", { name: /Load Sample Household/i }).click();
    await page.getByRole("tablist", { name: /Focus queues/i }).waitFor({ state: "visible" });

    await page.getByRole("tab", { name: /^Calendar/i }).click();

    // Verify zero button overlap inside every Calendar card footer on 1280x800 desktop
    const cardFooterOverlaps = await page.evaluate(() => {
      const overlaps: string[] = [];
      for (const article of Array.from(
        document.querySelectorAll<HTMLElement>("article[data-card-id]"),
      )) {
        const cardId = article.getAttribute("data-card-id") ?? "unknown";
        const buttons = Array.from(
          article.querySelectorAll<HTMLButtonElement>(
            'button[data-testid="calendar-reschedule-btn"], button[aria-label^="Mark "], button[aria-label^="Clear check-in"], button[aria-label^="Unlock "], button[aria-label^="Highlight related"], button[aria-label^="View "]',
          ),
        ).map((btn) => ({
          label: btn.getAttribute("aria-label") ?? btn.textContent ?? "",
          rect: btn.getBoundingClientRect(),
        }));
        for (let i = 0; i < buttons.length; i += 1) {
          for (let j = i + 1; j < buttons.length; j += 1) {
            const a = buttons[i];
            const b = buttons[j];
            if (!a || !b) continue;
            const horizOverlap = a.rect.left < b.rect.right - 1 && b.rect.left < a.rect.right - 1;
            const vertOverlap = a.rect.top < b.rect.bottom - 1 && b.rect.top < a.rect.bottom - 1;
            if (horizOverlap && vertOverlap) {
              overlaps.push(`${cardId}: "${a.label}" overlaps "${b.label}"`);
            }
          }
        }
      }
      return overlaps;
    });
    expect(cardFooterOverlaps).toEqual([]);

    // Open Reminder settings directly from the top-bar Bell button
    await page
      .locator("header")
      .getByRole("button", { name: /Reminder settings/i })
      .click();

    const reminderDialog = page.getByRole("dialog", { name: /Reminder settings/i });
    await expect(reminderDialog).toBeVisible();

    const desktopControlsUnclipped = await page.evaluate(() => {
      const dialog = document.querySelector<HTMLElement>('[role="dialog"]');
      if (!dialog) return ["Missing Reminder settings dialog"];
      const dialogRect = dialog.getBoundingClientRect();
      const vw = window.innerWidth;
      const vh = window.innerHeight;
      const failures: string[] = [];
      if (dialogRect.top < 0 || dialogRect.bottom > vh + 1) {
        failures.push(
          `Dialog outside viewport: [${dialogRect.top}, ${dialogRect.bottom}] vs ${vh}`,
        );
      }
      const controls: { label: string; el: HTMLElement | null }[] = [
        { label: "Browser alerts switch", el: dialog.querySelector('[role="switch"]') },
        ...Array.from(
          dialog.querySelectorAll<HTMLElement>('input[type="checkbox"]:not([role="switch"])'),
        ).map((el, idx) => ({ label: `Category checkbox #${idx + 1}`, el })),
        {
          label: "Test browser alert",
          el:
            Array.from(dialog.querySelectorAll<HTMLButtonElement>("button")).find((b) =>
              /Test browser alert/i.test(b.textContent ?? ""),
            ) ?? null,
        },
      ];
      if (controls.length !== 5) {
        failures.push(
          `Expected 5 controls (1 switch + 3 checkboxes + 1 test button), found ${controls.length}`,
        );
      }
      for (const item of controls) {
        if (!item.el) {
          failures.push(`Missing control: ${item.label}`);
          continue;
        }
        const rect = item.el.getBoundingClientRect();
        if (
          rect.top < dialogRect.top - 1 ||
          rect.bottom > dialogRect.bottom + 1 ||
          rect.top < 0 ||
          rect.bottom > vh + 1 ||
          rect.left < 0 ||
          rect.right > vw + 1
        ) {
          failures.push(
            `${item.label} clipped: rect=[${rect.top.toFixed(1)}, ${rect.bottom.toFixed(1)}] dialog=[${dialogRect.top.toFixed(1)}, ${dialogRect.bottom.toFixed(1)}] vh=${vh}`,
          );
        }
      }
      return failures;
    });
    expect(desktopControlsUnclipped).toEqual([]);
  });
});

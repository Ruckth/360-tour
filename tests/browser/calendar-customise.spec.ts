import { expect, test, type Page } from "@playwright/test";
import { Taps, openDesk } from "./helpers/desk-taps";

/*
 * The calendar's Customise popover on the desk fixture (booking-desk-fixture.tsx): colour by
 * status, service or staff/villa; zoom; reorder and hide columns; reset. Preferences are saved to
 * the fixture's account store, which ?prefs= seeds as if they were saved on another device.
 * Staff columns start Nok, Ploy, Mali, Dao; Anna Schmidt's Hot stone 60 is with Mali.
 */
test.use({ timezoneId: "Asia/Bangkok" });

const VIEWPORTS = { phone: { width: 390, height: 844 }, desktop: { width: 1280, height: 800 } } as const;
const calls = (page: Page) => page.evaluate(() => window.desk.calls());
const chip = (page: Page, guest: string) => page.locator("[data-slot=event-calendar-event]", { hasText: guest }).first();
const chipColor = (page: Page, guest: string) =>
  chip(page, guest).evaluate((el) => (el.closest("[style*='--ec-event-color']") as HTMLElement | null)?.style.getPropertyValue("--ec-event-color"));
/** Staff column names, left to right (each header shows avatar initials, then the name over its count). */
const columns = (page: Page) => page.locator("[data-slot=event-calendar-resource-header] span.text-sm.font-semibold").allInnerTexts();
const customise = (page: Page) => page.getByRole("button", { name: "Customise" });

for (const [size, viewport] of Object.entries(VIEWPORTS)) {
  test.describe(size, () => {
    test.use({ viewport });

    test("colours the staff calendar by service in two taps, with a legend and no layout shift", async ({ page }) => {
      await openDesk(page, "?view=staff");
      const toolbar = page.getByTestId("calendar-toolbar");
      const before = await toolbar.boundingBox();
      const taps = new Taps(page);
      await taps.tap(customise(page), "Customise");
      await taps.tap(page.getByRole("button", { name: "Service", exact: true }), "Service");
      expect(taps.summary()).toMatchObject({ taps: 2, scrolls: 0 });

      await expect(page.getByRole("button", { name: "Service", exact: true })).toHaveAttribute("aria-pressed", "true");
      await expect(page.getByRole("button", { name: "Status", exact: true })).toHaveAttribute("aria-pressed", "false");
      await expect(page.getByRole("dialog").getByRole("list", { name: "Colour key" })).toContainText("Hot stone 60");
      expect(await calls(page)).toContainEqual({ name: "updateCalendarPreferences", args: { calendar: "staff", colorBy: "service" } });
      // The popover floats over the calendar: the toolbar keeps its size and nothing scrolls sideways.
      expect(await toolbar.boundingBox()).toEqual(before);
      expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);

      if (size === "desktop") {
        // Hot stone 60 is the third service: the third automatic preset. By staff, Mali's own colour.
        await expect.poll(() => chipColor(page, "Anna Schmidt")).toBe("var(--calendar-green)");
        await page.getByRole("button", { name: "Staff", exact: true }).click();
        await expect.poll(() => chipColor(page, "Anna Schmidt")).toBe("#7c3aed");
        await page.keyboard.press("Escape");
        await expect(page.getByRole("list", { name: "Colour key" })).toContainText("Mali");
      }
    });
  });
}

test.describe("desktop columns", () => {
  test.use({ viewport: VIEWPORTS.desktop });

  test("hides, reorders by button, keyboard and drag, then resets to default", async ({ page }) => {
    await openDesk(page, "?view=staff");
    await expect.poll(() => columns(page)).toEqual(["Nok", "Ploy", "Mali", "Dao"]);
    await customise(page).click();
    const dialog = page.getByRole("dialog");

    await dialog.getByRole("checkbox", { name: "Ploy" }).uncheck();
    await expect.poll(() => columns(page)).toEqual(["Nok", "Mali", "Dao"]);
    await expect(dialog).toContainText("3 of 4 shown");

    await dialog.getByRole("button", { name: "Move Dao up" }).click();
    await expect.poll(() => columns(page)).toEqual(["Nok", "Dao", "Mali"]);

    const nok = dialog.getByRole("button", { name: "Reorder Nok" });
    await nok.focus();
    await page.keyboard.press("ArrowDown");
    await page.keyboard.press("ArrowDown");
    await expect.poll(() => columns(page)).toEqual(["Dao", "Nok", "Mali"]);
    await expect(nok).toBeFocused();

    // Drag Mali's handle onto Ploy's row (the first row): Mali becomes the first column.
    const handle = await dialog.getByRole("button", { name: "Reorder Mali" }).boundingBox();
    const target = await dialog.locator("[data-column-id]").first().boundingBox();
    await page.mouse.move(handle!.x + handle!.width / 2, handle!.y + handle!.height / 2);
    await page.mouse.down();
    await page.mouse.move(target!.x + 20, target!.y + target!.height / 2, { steps: 6 });
    await page.mouse.up();
    await expect.poll(() => columns(page)).toEqual(["Mali", "Dao", "Nok"]);

    await dialog.getByRole("button", { name: "Reset to default" }).click();
    await expect.poll(() => columns(page)).toEqual(["Nok", "Ploy", "Mali", "Dao"]);
    await expect(dialog.getByRole("button", { name: "Status", exact: true })).toHaveAttribute("aria-pressed", "true");
    await expect(dialog.getByRole("button", { name: "Reset to default" })).toBeDisabled();
    expect((await calls(page)).map((call) => call.name)).toContain("resetCalendarPreferences");
  });

  test("opens with the view, zoom and colours saved on another device, and zooms in one tap", async ({ page }) => {
    const saved = { staff: { calendar: "staff", view: "week", density: "compact", colorBy: "service", updatedAt: 1 } };
    await openDesk(page, `?view=staff&prefs=${encodeURIComponent(JSON.stringify(saved))}`);
    await expect(page.getByRole("radio", { name: "Week", exact: true })).toHaveAttribute("aria-checked", "true");
    const hourHeight = () => page.locator("[data-slot=event-calendar-time-grid]").first().evaluate((el) => getComputedStyle(el).getPropertyValue("--ec-hour-height").trim());
    await expect.poll(hourHeight).toBe("2.75rem");
    await customise(page).click();
    await page.getByRole("button", { name: "Large", exact: true }).click();
    await expect.poll(hourHeight).toBe("6rem");
    expect(await calls(page)).toContainEqual({ name: "updateCalendarPreferences", args: { calendar: "staff", density: "spacious" } });
  });

  test("colours the hotel calendar by villa", async ({ page }) => {
    await openDesk(page);
    await customise(page).click();
    await expect(page.getByRole("button", { name: "Service", exact: true })).toHaveCount(0);
    // A long villa name truncates inside the popover instead of widening it past its edge.
    expect(await page.getByRole("dialog").evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(true);
    await page.getByRole("button", { name: "Villa", exact: true }).click();
    await expect.poll(() => chipColor(page, "Anna Schmidt")).toMatch(/^var\(--calendar-[a-z]+\)$/);
    expect(await calls(page)).toContainEqual({ name: "updateCalendarPreferences", args: { calendar: "hotel", colorBy: "resource" } });
  });
});

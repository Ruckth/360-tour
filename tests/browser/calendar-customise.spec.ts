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

test("phone hotel calendar: Customise opens from ⋯, stays open, and gives the focus back", async ({ page }) => {
  await page.setViewportSize(VIEWPORTS.phone);
  await openDesk(page);
  const more = page.getByRole("button", { name: "More calendar tools" });
  await more.click();
  await page.getByRole("menuitem", { name: "Customise" }).click();
  const dialog = page.getByRole("dialog");
  await expect(page.getByRole("menu")).toHaveCount(0);
  await dialog.getByRole("button", { name: "Villa", exact: true }).click();
  await expect(dialog.getByRole("button", { name: "Villa", exact: true })).toHaveAttribute("aria-pressed", "true");
  expect(await calls(page)).toContainEqual({ name: "updateCalendarPreferences", args: { calendar: "hotel", colorBy: "resource" } });
  const box = (await dialog.boundingBox())!;
  expect(box.x).toBeGreaterThanOrEqual(0);
  expect(box.x + box.width).toBeLessThanOrEqual(VIEWPORTS.phone.width);
  await page.keyboard.press("Escape");
  await expect(dialog).toHaveCount(0);
  await expect(more).toBeFocused();
});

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
    const rowHeight = () => page.locator("[data-week-cell]").first().evaluate((el) => Math.round(el.getBoundingClientRect().height / parseFloat(getComputedStyle(document.documentElement).fontSize) * 10) / 10);
    await expect.poll(rowHeight).toBeLessThan(5);
    await customise(page).click();
    await page.getByRole("button", { name: "Large", exact: true }).click();
    await expect.poll(rowHeight).toBeGreaterThan(8);
    // The day follows the same zoom.
    await page.keyboard.press("Escape");
    await page.getByRole("radio", { name: "Day", exact: true }).click();
    await expect.poll(() => page.locator("[data-slot=event-calendar-time-gutter] > div").first().evaluate((el) => el.getBoundingClientRect().height)).toBe(96);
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

/*
 * Audit fixes: shared browsers, slow and failing writes, a fresh device, zoom and scrolling, the
 * villa filter, short screens, drags released outside the list and archived services.
 */
// Saved rows are keyed by the mock Clerk user id (booking-desk-fixture.tsx).
const PLOY = "user_fixture";
const BOB_EMAIL = "bob@auraliscove.co";
const BOB = `user_${BOB_EMAIL}`;
const accounts = (page: Page) => page.evaluate(() => window.desk.preferences());
const pressed = (page: Page, name: string) => page.getByRole("dialog").getByRole("button", { name, exact: true });

test.describe("desktop preferences under real conditions", () => {
  test.use({ viewport: VIEWPORTS.desktop });

  test("another account on this browser never sees or saves the previous account's layout", async ({ page }) => {
    await openDesk(page, "?view=staff");
    await customise(page).click();
    await page.getByRole("dialog").getByRole("checkbox", { name: "Ploy" }).uncheck();
    await expect.poll(() => columns(page)).toEqual(["Nok", "Mali", "Dao"]);

    // Bob signs in on the same browser; his saved layout is still loading.
    await openDesk(page, `?view=staff&account=${BOB_EMAIL}&holdPrefs=1`);
    await expect.poll(() => columns(page)).toEqual(["Nok", "Ploy", "Mali", "Dao"]);
    await expect(customise(page)).toBeDisabled();
    await page.evaluate(() => window.dispatchEvent(new Event("fixture-release-prefs")));
    await expect(customise(page)).toBeEnabled();
    await customise(page).click();
    await page.getByRole("dialog").getByRole("checkbox", { name: "Mali" }).uncheck();
    await expect.poll(() => columns(page)).toEqual(["Nok", "Ploy", "Dao"]);

    const saved = await accounts(page);
    expect(saved[BOB].staff).toMatchObject({ hiddenColumns: ["fxstaff000003"] });
    expect(saved[PLOY].staff).toMatchObject({ hiddenColumns: ["fxstaff000002"] });
  });

  test("a re-created identity with the same email never sees the old identity's layout", async ({ page }) => {
    await openDesk(page, "?view=staff&clerkUser=user_ploy_old");
    await customise(page).click();
    await page.getByRole("dialog").getByRole("checkbox", { name: "Ploy" }).uncheck();
    await expect.poll(() => columns(page)).toEqual(["Nok", "Mali", "Dao"]);

    // Same email (same fixture account), new Clerk user id. While its row loads, only a cache could
    // leak; once it loads, only a server row keyed by email could.
    await openDesk(page, "?view=staff&clerkUser=user_ploy_new&holdPrefs=1");
    await expect.poll(() => columns(page)).toEqual(["Nok", "Ploy", "Mali", "Dao"]);
    await page.evaluate(() => window.dispatchEvent(new Event("fixture-release-prefs")));
    await expect(customise(page)).toBeEnabled();
    await expect.poll(() => columns(page)).toEqual(["Nok", "Ploy", "Mali", "Dao"]);
    await customise(page).click();
    await expect(pressed(page, "Reset to default")).toBeDisabled();
    // The old identity's saved row is still there, untouched.
    expect((await accounts(page)).user_ploy_old.staff).toMatchObject({ hiddenColumns: ["fxstaff000002"] });
  });

  test("a fresh account never inherits this browser's old per-device view or hidden staff", async ({ page }) => {
    await page.addInitScript(() => {
      if (sessionStorage.getItem("seeded")) return;
      sessionStorage.setItem("seeded", "1");
      localStorage.setItem("admin.staff.view", "week");
      localStorage.setItem("admin.staff.hiddenStaff", JSON.stringify(["fxstaff000002"]));
    });
    await openDesk(page, "?view=staff");
    await expect(page.getByRole("radio", { name: "Day", exact: true })).toHaveAttribute("aria-checked", "true");
    await expect.poll(() => columns(page)).toEqual(["Nok", "Ploy", "Mali", "Dao"]);
    await customise(page).click();
    await pressed(page, "Compact").click();
    await expect.poll(async () => (await accounts(page))[PLOY]?.staff).toMatchObject({ density: "compact" });
    const row = (await accounts(page))[PLOY].staff;
    expect(row).not.toHaveProperty("view");
    expect(row).not.toHaveProperty("hiddenColumns");
    expect(await page.evaluate(() => [localStorage.getItem("admin.staff.view"), localStorage.getItem("admin.staff.hiddenStaff")])).toEqual([null, null]);
  });

  test("while the layout loads, the view switch and staff filter wait with a visible loading state", async ({ page }) => {
    await openDesk(page, "?view=staff&holdPrefs=1");
    // Sighted users read the message, not only a spinner.
    await expect(page.getByText("Loading your calendar layout", { exact: true }).first()).toBeVisible();
    await expect(page.getByRole("radio", { name: "Week", exact: true })).toBeDisabled();
    await expect(page.getByRole("button", { name: /of 4 staff/ })).toBeDisabled();
    await expect(customise(page)).toBeDisabled();
    await page.evaluate(() => window.dispatchEvent(new Event("fixture-release-prefs")));
    await expect(page.getByText("Loading your calendar layout", { exact: true })).toHaveCount(0);
    await page.getByRole("radio", { name: "Week", exact: true }).click();
    await expect(page.getByRole("radio", { name: "Week", exact: true })).toHaveAttribute("aria-checked", "true");
    await expect(page.getByRole("button", { name: /of 4 staff/ })).toBeEnabled();
  });

  test("a quick second edit keeps the first while both saves are slow", async ({ page }) => {
    await openDesk(page, `?view=staff&slowPrefs=700&prefs=${encodeURIComponent(JSON.stringify({ staff: { calendar: "staff", view: "resource", updatedAt: 1 } }))}`);
    const week = page.getByRole("radio", { name: "Week", exact: true });
    await week.click();
    await customise(page).click();
    await pressed(page, "Compact").click();
    await expect(week).toHaveAttribute("aria-checked", "true");
    await expect.poll(async () => (await accounts(page))[PLOY]?.staff, { timeout: 5000 }).toMatchObject({ view: "week", density: "compact" });
    await expect(week).toHaveAttribute("aria-checked", "true");
    const writes = (await calls(page)).filter((call) => call.name === "updateCalendarPreferences").map((call) => call.args);
    expect(writes).toEqual([{ calendar: "staff", view: "week" }, { calendar: "staff", density: "compact" }]);
  });

  test("an edit right after Reset never brings the old view or hidden staff back", async ({ page }) => {
    const saved = { staff: { calendar: "staff", view: "week", hiddenColumns: ["fxstaff000002"], updatedAt: 1 } };
    await openDesk(page, `?view=staff&slowPrefs=700&prefs=${encodeURIComponent(JSON.stringify(saved))}`);
    await expect(page.getByRole("radio", { name: "Week", exact: true })).toHaveAttribute("aria-checked", "true");
    await customise(page).click();
    await pressed(page, "Reset to default").click();
    await pressed(page, "Compact").click();
    await expect.poll(async () => (await accounts(page))[PLOY]?.staff, { timeout: 5000 }).toMatchObject({ density: "compact" });
    const row = (await accounts(page))[PLOY].staff;
    expect(row).not.toHaveProperty("view");
    expect(row).not.toHaveProperty("hiddenColumns");
    await expect(page.getByRole("radio", { name: "Day", exact: true })).toHaveAttribute("aria-checked", "true");
    await expect.poll(() => columns(page)).toEqual(["Nok", "Ploy", "Mali", "Dao"]);
  });

  test("a failed save rolls the change back and says so", async ({ page }) => {
    await openDesk(page, "?view=staff&failPrefs=1");
    await customise(page).click();
    await pressed(page, "Service").click();
    await expect(page.getByRole("dialog").getByRole("alert")).toContainText("The network dropped");
    await expect(pressed(page, "Status")).toHaveAttribute("aria-pressed", "true");
    await expect(pressed(page, "Service")).toHaveAttribute("aria-pressed", "false");
  });

  test("a fresh browser reads the saved row, and a reload keeps later changes", async ({ page, browser }) => {
    await openDesk(page, "?view=staff");
    await page.getByRole("radio", { name: "Week", exact: true }).click();
    await customise(page).click();
    await pressed(page, "Staff").click();
    await expect.poll(async () => (await accounts(page))[PLOY]?.staff).toMatchObject({ view: "week", colorBy: "resource" });
    const row = (await accounts(page))[PLOY];

    const other = await browser.newContext({ viewport: VIEWPORTS.desktop, timezoneId: "Asia/Bangkok" });
    try {
      const fresh = await other.newPage();
      await openDesk(fresh, `?view=staff&prefs=${encodeURIComponent(JSON.stringify(row))}`);
      await expect(fresh.getByRole("radio", { name: "Week", exact: true })).toHaveAttribute("aria-checked", "true");
      await customise(fresh).click();
      await expect(pressed(fresh, "Staff")).toHaveAttribute("aria-pressed", "true");
      await pressed(fresh, "Large").click();
      await fresh.reload();
      await fresh.locator("[data-fixture-ready]").waitFor();
      await customise(fresh).click();
      await expect(pressed(fresh, "Large")).toHaveAttribute("aria-pressed", "true");
    } finally {
      await other.close();
    }
  });

  test("the off-screen appointment jump lands on the appointment after zooming", async ({ page }) => {
    await openDesk(page, "?view=staff");
    await customise(page).click();
    await pressed(page, "Large").click();
    await page.keyboard.press("Escape");
    await page.getByRole("button", { name: "Show appointment at 16:00" }).click();
    // The jump puts 16:00 at the top of the scrolling grid, measured at the current zoom.
    const offset = () => chip(page, "Anna Schmidt").evaluate((el) => {
      const viewport = el.closest("[data-slot=scroll-area-viewport]")!;
      return el.getBoundingClientRect().top - viewport.getBoundingClientRect().top;
    });
    await expect.poll(offset).toBeGreaterThanOrEqual(-2);
    expect(await offset()).toBeLessThan(24);
  });

  test("the villa filter keeps villa colours and shows the columns it decides", async ({ page }) => {
    await openDesk(page);
    await customise(page).click();
    await pressed(page, "Villa").click();
    await page.keyboard.press("Escape");
    const before = await chipColor(page, "Maya Lin");
    const picker = page.getByRole("button", { name: /^Villa:/ });
    await picker.click();
    await page.getByRole("option", { name: /Garden Villa/ }).click();
    await expect(chip(page, "Anna Schmidt")).toHaveCount(0);
    await expect.poll(() => chipColor(page, "Maya Lin")).toBe(before);

    await customise(page).click();
    const dialog = page.getByRole("dialog");
    await expect(dialog).toContainText("1 of 4 shown");
    await expect(dialog).toContainText("Showing one villa");
    await expect(dialog.getByRole("checkbox", { name: "Garden Villa" })).toBeChecked();
    await expect(dialog.getByRole("checkbox", { name: "Garden Villa" })).toBeDisabled();
    await expect(dialog.getByRole("checkbox", { name: "Ocean Suite" })).not.toBeChecked();
  });

  test("the popover stays on a short screen and scrolls inside", async ({ page }) => {
    await page.setViewportSize({ width: 1280, height: 420 });
    await openDesk(page, "?view=staff");
    await customise(page).click();
    const box = await page.getByRole("dialog").boundingBox();
    expect(box!.y + box!.height).toBeLessThanOrEqual(420);
    expect(await page.getByRole("dialog").evaluate((el) => el.scrollHeight > el.clientHeight)).toBe(true);
  });

  test("a drag released outside the list moves nothing", async ({ page }) => {
    await openDesk(page, "?view=staff");
    await customise(page).click();
    const dialog = page.getByRole("dialog");
    const handle = await dialog.getByRole("button", { name: "Reorder Mali" }).boundingBox();
    const first = await dialog.locator("[data-column-id]").first().boundingBox();
    await page.mouse.move(handle!.x + handle!.width / 2, handle!.y + handle!.height / 2);
    await page.mouse.down();
    await page.mouse.move(first!.x + 20, first!.y + first!.height / 2, { steps: 4 });
    await page.mouse.move(20, 20, { steps: 4 });
    await page.mouse.up();
    await expect.poll(() => columns(page)).toEqual(["Nok", "Ploy", "Mali", "Dao"]);
    expect((await calls(page)).map((call) => call.name)).not.toContain("updateCalendarPreferences");
  });

  test("colouring by service keeps an archived service that is still on screen in the key", async ({ page }) => {
    await openDesk(page, "?view=staff&archivedService=1");
    await customise(page).click();
    await pressed(page, "Service").click();
    await expect(page.getByRole("dialog").getByRole("list", { name: "Colour key" })).toContainText("Hot stone 60");
  });
});

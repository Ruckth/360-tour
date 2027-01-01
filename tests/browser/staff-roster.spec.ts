import { expect, test, type Page } from "@playwright/test";

/*
 * D24: the phone roster never pans sideways, whatever the week (staff-roster-fixture.tsx).
 * Fixed weeks instead of "today + n", so a wide week label is always covered.
 */
const WEEKS = [
  "2027-03-01", // 1 Mar – 7 Mar 2027: one-digit days
  "2027-03-08", // 8 Mar – 14 Mar 2027: the first two-digit end
  "2027-03-22", // 22 Mar – 28 Mar 2027: two-digit days at both ends
  "2027-03-29", // 29 Mar – 4 Apr 2027: across two months
  "2027-12-27", // 27 Dec 2027 – 2 Jan 2028: across two years
];

/** No page-level horizontal panning: nothing is wider than the viewport. */
async function expectNoHorizontalPan(page: Page) {
  const overflow = await page.evaluate(() => ({
    page: document.documentElement.scrollWidth - window.innerWidth,
    body: document.body.scrollWidth - window.innerWidth,
  }));
  expect(overflow.page).toBeLessThanOrEqual(0);
  expect(overflow.body).toBeLessThanOrEqual(0);
}

for (const width of [320, 390]) {
  test.describe(`${width} px phone`, () => {
    test.use({ viewport: { width, height: 844 } });
    for (const week of WEEKS) {
      test(`the week of ${week} fits without panning`, async ({ page }) => {
        await page.goto(`/tests/browser/staff-roster.html?path=/admin/staff/roster&date=${week}&lastBatch=1`);
        await page.locator("[data-fixture-ready]").waitFor();
        const dayPicker = page.getByRole("group", { name: "Day to edit" });
        await expect(dayPicker).toBeVisible();
        // The whole week label stays readable: nothing is cut off with an ellipsis.
        const label = page.getByRole("button", { name: /^Week of .*Choose another week$/ }).locator("span");
        expect(await label.evaluate((span) => span.scrollWidth - span.clientWidth)).toBeLessThanOrEqual(0);
        // Nothing spills out of the roster card, even into its padding.
        const card = page.locator("section").filter({ has: dayPicker });
        expect(await card.evaluate((section) => section.scrollWidth - section.clientWidth)).toBeLessThanOrEqual(0);
        await expectNoHorizontalPan(page);

        await page.getByRole("group", { name: "Roster view" }).getByRole("button", { name: "Week", exact: true }).click();
        await expect(page.getByRole("grid")).toBeVisible();
        await expectNoHorizontalPan(page);
      });
    }
  });
}

test("the roster fits its panel and keeps the linked shift selected across views", async ({ page }) => {
  await page.setViewportSize({ width: 768, height: 900 });
  await page.goto("/tests/browser/staff-roster.html?path=/admin/staff/roster&date=2026-11-12&staff=fxstaff1");
  const modes = page.getByRole("group", { name: "Roster view" });
  const dayShift = page.locator('li button[data-staff-id="fxstaff1"]');
  await expect(dayShift).toBeFocused();
  await page.setViewportSize({ width: 900, height: 720 });
  await expect(dayShift).toBeFocused();
  await expect(dayShift).toHaveAttribute("aria-pressed", "true");
  await modes.getByRole("button", { name: "Week" }).click();
  await expect(page.getByRole("grid")).toBeVisible();
  await modes.getByRole("button", { name: "Day" }).click();
  await expect(dayShift).toHaveAttribute("aria-pressed", "true");
  await page.setViewportSize({ width: 1280, height: 900 });
  await expect(modes).toBeHidden();
  await expect(page.getByRole("grid")).toBeVisible();
  await page.evaluate(() => { document.documentElement.style.fontSize = "200%"; });
  await expect(dayShift).toHaveAttribute("aria-pressed", "true");
  await page.evaluate(() => { document.documentElement.style.fontSize = ""; });
  await expect(page.getByRole("grid")).toBeVisible();
  await page.setViewportSize({ width: 768, height: 900 });
  await expect(dayShift).toHaveAttribute("aria-pressed", "true");
});

test.describe("390 px phone: the week's own actions", () => {
  test.use({ viewport: { width: 390, height: 844 } });

  test("sit behind one ⋯ menu, and its dialogs hand focus back to ⋯", async ({ page }) => {
    await page.goto("/tests/browser/staff-roster.html?path=/admin/staff/roster&date=2027-03-01");
    await page.locator("[data-fixture-ready]").waitFor();
    // The wide-screen buttons are hidden on phones (F-25), so neither shows twice.
    await expect(page.locator("button", { hasText: "Make this week the default" })).toBeHidden();
    await expect(page.locator("button", { hasText: "Copy this week" })).toBeHidden();

    const more = page.getByRole("button", { name: "Week actions" });
    await more.click();
    const menu = page.getByRole("menu", { name: "Week actions" });
    await expect(menu.getByRole("menuitem")).toHaveText(["Copy this week…", "Make this week the default", "Add time off…"]);
    await menu.getByRole("menuitem", { name: "Make this week the default" }).click();
    const confirm = page.getByRole("alertdialog", { name: "Make this week the default?" });
    await expect(confirm).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(confirm).toBeHidden();
    // The menu item that opened it is gone; focus must not fall to the page.
    await expect(more).toBeFocused();

    await more.click();
    await menu.getByRole("menuitem", { name: "Copy this week…" }).click();
    const copy = page.getByRole("dialog", { name: "Copy this week forward" });
    await expect(copy).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(copy).toBeHidden();
    await expect(more).toBeFocused();
  });
});

// However large the text or small the phone, the bar for the picked cells leaves the next one in reach.
for (const [width, height, size] of [[390, 844, 100], [390, 844, 200], [320, 568, 100], [1440, 700, 100]] as const) test(`the bar for picked cells never hides them: ${width}x${height}, ${size}% text`, async ({ page }) => {
  await page.setViewportSize({ width, height });
  await page.goto("/tests/browser/staff-roster.html?layout&date=2026-11-09");
  await page.locator("[data-fixture-ready]").waitFor();
  await page.addStyleTag({ content: `html { font-size: ${size}% !important }` });
  const bar = page.getByRole("toolbar", { name: "Change selected cells" });
  const cells = page.locator("button[data-staff-id][aria-pressed], td[data-row][data-col]").locator("visible=true");
  await cells.last().click();
  await expect(bar).toContainText("1 cell selected");
  for (const cell of [cells.last(), cells.first()]) {
    await cell.evaluate((el) => el.scrollIntoView({ block: "nearest" }));
    await expect.poll(async () => {
      const [box, tool] = [(await cell.boundingBox())!, (await bar.boundingBox())!];
      return box.y + box.height <= tool.y + 1 && tool.height <= height * 0.4 + 1;
    }).toBe(true);
  }
  // Its last action is still reached inside it.
  await bar.getByRole("button", { name: "Clear selection" }).click();
  await expect(bar).toContainText("Select cells");
});

// With large text the seven days stay side by side, and the hours go under the name instead of in its place.
for (const [width, size] of [[320, 100], [390, 200]] as const) test.describe(`touch, ${width} px, ${size}% text`, () => {
  test.use({ viewport: { width, height: 844 }, hasTouch: true });

  test("every day and every name is in sight", async ({ page }) => {
    await page.goto("/tests/browser/staff-roster.html?path=/admin/staff/roster&date=2026-11-09");
    await page.locator("[data-fixture-ready]").waitFor();
    await page.addStyleTag({ content: `html { font-size: ${size}% !important }` });
    const days = page.getByRole("group", { name: "Day to edit" }).getByRole("button");
    await expect(days).toHaveCount(7);
    await expect.poll(() => days.evaluateAll((all) => all.every((day, at) => {
      const box = day.getBoundingClientRect();
      return box.left >= 0 && box.right <= innerWidth && box.height >= 44 && (!at || box.left >= all[at - 1].getBoundingClientRect().right - 1);
    }))).toBe(true);
    const names = page.locator("li button[data-staff-id] .truncate.font-semibold");
    expect(await names.evaluateAll((all) => Math.min(...all.map((name) => name.getBoundingClientRect().width)))).toBeGreaterThan(size);
    await expectNoHorizontalPan(page);
  });
});

// A therapist's window on a phone: the seven days in one row, and the break's times whole, also with large text.
for (const size of [100, 200]) test.describe(`a therapist's window, 390 px, ${size}% text`, () => {
  test.use({ viewport: { width: 390, height: 844 }, hasTouch: true });

  test("the working days and the break's times are whole", async ({ page }) => {
    await page.goto("/tests/browser/staff-roster.html?path=/admin/staff/staff&tab=staff&role=owner");
    await page.locator("[data-fixture-ready]").waitFor();
    await page.addStyleTag({ content: `html { font-size: ${size}% !important }` });
    await page.getByRole("button", { name: /^Edit Siriporn/ }).click();
    const dialog = page.getByRole("dialog", { name: /^Edit Siriporn/ });
    const days = dialog.getByRole("group", { name: "Working days" }).getByRole("button");
    await expect(days).toHaveText(["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"]);
    const whole = (all: (HTMLElement | SVGElement)[]) => all.filter((one) => one.scrollWidth > one.clientWidth + 1).length;
    expect(await days.evaluateAll(whole)).toBe(0);
    if (size === 100) expect(new Set(await days.evaluateAll((all) => all.map((day) => Math.round(day.getBoundingClientRect().top)))).size).toBe(1);
    await days.nth(6).click();
    await expect(days.nth(6)).toHaveAttribute("aria-pressed", "true");
    for (const name of ["Shift start", "Shift end", "Break start", "Break end"]) {
      const time = dialog.getByRole("combobox", { name: new RegExp(`^${name} (hour|minute)$`) });
      await expect(time).toHaveCount(2);
      expect(await time.evaluateAll((all) => all.filter((one) => {
        const box = one.getBoundingClientRect(), words = one.querySelector("span")!;
        return box.right > innerWidth || box.width < 64 || words.scrollWidth > words.clientWidth + 1;
      }).length)).toBe(0);
    }
    expect(await dialog.evaluate((one) => one.scrollWidth - one.clientWidth)).toBeLessThanOrEqual(0);
  });
});

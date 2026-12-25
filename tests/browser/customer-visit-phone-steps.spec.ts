import { expect, test, type Page } from "@playwright/test";
import { step, steps } from "./customer-visit/steps";

/* On a phone the step bars are one button that opens the list of steps, and today's strip starts at a name. */
const open = (query: string) => `/tests/browser/customer-visit.html?switches=on&as=owner&${query}`;
const fits = async (page: Page) => expect(await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)).toBeLessThanOrEqual(0);

test.describe("on a phone", () => {
  test.use({ hasTouch: true, viewport: { width: 390, height: 844 } });

  test("the bars open the list of steps, and a tap there goes to that step", async ({ page }, info) => {
    test.setTimeout(120_000);
    const errors: string[] = [];
    page.on("pageerror", (error) => errors.push(error.message));
    await page.goto(open("path=/admin/customers/james"));
    await expect(page.getByRole("heading", { name: "James Porter", level: 1 })).toBeVisible({ timeout: 60_000 });
    await page.getByRole("link", { name: "Stay today" }).tap();
    await expect(page.locator("section[aria-label='Airport car']")).toBeVisible();

    // One button for all of the bars, and nothing else to press among them.
    const all = page.getByRole("button", { name: "All steps" });
    await expect(all).toHaveCount(1);
    await expect(steps(page).getByRole("button")).toHaveCount(0);
    expect((await all.boundingBox())!.height).toBeGreaterThanOrEqual(44);

    await all.tap();
    const sheet = page.getByRole("dialog", { name: "All steps" });
    const names = sheet.getByRole("list", { name: "Steps" }).getByRole("button");
    await expect(names).toHaveText([/Airport carNow$/, /RegistrationTo do$/, /BalanceTo do$/, /KeyTo do$/, /NoteTo do$/]);
    for (const box of await names.evaluateAll((buttons) => buttons.map((button) => button.getBoundingClientRect().height))) expect(box).toBeGreaterThanOrEqual(44);
    await fits(page);
    await page.screenshot({ path: info.outputPath("all-steps.png") });

    // Closed without a choice, nothing moved.
    await page.keyboard.press("Escape");
    await expect(sheet).toBeHidden();
    await expect(page.locator("section[aria-label='Airport car']")).toBeVisible();

    await all.tap();
    await names.filter({ hasText: "Registration" }).tap();
    await expect(sheet).toBeHidden();
    await expect(page.locator("section[aria-label='Registration']")).toBeVisible();
    await expect(page.locator("section[aria-label='Airport car']")).toBeHidden();

    // Back to the first; done in their order the next step comes by itself, with no tap on the bars.
    await all.tap();
    await names.filter({ hasText: "Airport car" }).tap();
    await page.getByRole("button", { name: "Confirm airport car" }).tap();
    await expect(step(page, /Airport car/)).toContainText("Done");
    await expect(page.locator("section[aria-label='Registration']")).toBeVisible();
    await all.tap();
    await expect(names.first()).toContainText(/Done by .+, \d\d:\d\d/);
    expect(errors).toEqual([]);
  });

  test("today's strip starts at the start of a name, with the open one whole", async ({ page }, info) => {
    test.setTimeout(150_000);
    await page.goto(open("path=/admin/customers/james"));
    const strip = page.getByRole("navigation", { name: "Today’s visits" }).locator("> div");
    await expect(strip.getByRole("link").first()).toBeVisible({ timeout: 60_000 });
    const chips = await strip.getByRole("link").count();
    expect(chips).toBeGreaterThan(3);
    for (let i = 0; i < chips; i++) {
      await strip.getByRole("link").nth(i).evaluate((link) => (link as HTMLElement).click());
      await expect(strip.getByRole("link").nth(i)).toHaveAttribute("aria-current", "page");
      const seen = await strip.evaluate((row) => {
        const edge = row.getBoundingClientRect(), now = row.querySelector('[aria-current="page"]')!, open = now.getBoundingClientRect();
        const before = now.previousElementSibling?.getBoundingClientRect();
        return {
          cut: [...row.querySelectorAll("a")].filter((chip) => { const box = chip.getBoundingClientRect(); return box.left < edge.left - 1 && box.right > edge.left + 1; }).length,
          whole: open.left >= edge.left - 1 && open.right <= edge.right + 1,
          // Whoever was before is in sight too.
          before: !before || before.left >= edge.left - 1,
        };
      });
      expect(seen, `chip ${i + 1} of ${chips}`).toEqual({ cut: 0, whole: true, before: true });
    }
    await expect(page.getByRole("heading", { name: "James Porter", level: 1 })).toBeVisible();
    await page.screenshot({ path: info.outputPath("strip.png") });
    await fits(page);
  });
});

test("wider, each step is its own button, as before", async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 844 });
  await page.goto(open("path=/admin/customers/james"));
  await expect(steps(page).getByRole("button").first()).toBeVisible({ timeout: 60_000 });
  await expect(page.getByRole("button", { name: "All steps" })).toHaveCount(0);
});

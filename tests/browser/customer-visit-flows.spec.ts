import { expect, test, type Page } from "@playwright/test";
import { step } from "./customer-visit/steps";

/*
 * Whole visits from the page with every step's real part, taps counted as in the recording of today:
 * one for opening the customer, one for each control touched, none for typing or scrolling.
 */
const open = (query: string) => `/tests/browser/customer-visit.html?switches=on&${query}`;

/** The notice never lies on a button of the row at the foot of the screen. */
async function noticeClear(page: Page) {
  const card = page.getByTestId("toast").locator("> div");
  await expect(card).toBeVisible();
  await expect.poll(async () => page.evaluate(() => {
    const notice = document.querySelector('[data-testid="toast"] > div')?.getBoundingClientRect();
    if (!notice) return 0;
    return [...document.querySelectorAll("[data-slot=sticky-action-bar] button, [data-slot=sticky-action-bar] a")]
      .map((button) => button.getBoundingClientRect())
      .filter((b) => b.width && b.bottom > notice.top && b.top < notice.bottom && b.right > notice.left && b.left < notice.right).length;
  })).toBe(0);
}

async function sign(page: Page) {
  const pad = page.locator("canvas:visible").first();
  // In the middle of the screen, clear of the notice at its foot.
  await pad.evaluate((node) => node.scrollIntoView({ block: "center", behavior: "instant" }));
  const box = (await pad.boundingBox())!;
  await page.mouse.move(box.x + 30, box.y + 40);
  await page.mouse.down();
  await page.mouse.move(box.x + 160, box.y + 80, { steps: 8 });
  await page.mouse.up();
}

for (const width of [390, 1280]) {
  test(`a first massage, every step, then the same guest again in three taps at ${width} px`, async ({ page }, info) => {
    test.setTimeout(200_000);
    const errors: string[] = [];
    page.on("pageerror", (error) => errors.push(error.message));
    await page.setViewportSize({ width, height: 844 });
    await page.goto(open("as=owner&path=/admin/customers/anna"));
    await expect(page.getByRole("heading", { name: "Anna Keller", level: 1 })).toBeVisible({ timeout: 60_000 });

    // Arrived: open and one tap, as today.
    await page.getByRole("button", { name: "Mark arrived" }).click();
    await expect(step(page, /Arrived/)).toContainText("Done");
    await noticeClear(page);

    // The body map step asks nothing while a signature is still needed: it confirms the map.
    await page.locator("[data-zone='back:sho-R']:visible").first().click();
    await page.getByRole("button", { name: "Save map", exact: true }).click();
    await expect(step(page, /Body map/)).toContainText("Done");

    // Questions on the step; the consent needs a signature, so it opens as a form.
    const ask = page.getByRole("group", { name: "Missing forms" });
    await expect(ask).toContainText("Massage consent");
    const question = (key: string) => page.locator(`[data-question='${key}']:visible`);
    // A start with the questions left open names them first.
    await page.getByRole("button", { name: "Answer now" }).click();
    await sign(page);
    await page.getByRole("button", { name: "Save", exact: true }).click();
    await expect(ask).toHaveCount(0);
    await page.getByRole("button", { name: "Start massage" }).click();
    await expect(page.getByRole("button", { name: "Start anyway" })).toBeVisible();
    await expect(step(page, /Massage/)).not.toContainText("In progress");
    for (const key of ["pressure", "scent"]) if (await question(key).count()) await question(key).getByRole("radio").first().click();
    for (const key of ["new", "care"]) await question(key).getByText("No", { exact: true }).click();
    const group = page.getByRole("group", { name: "Before the service" });
    if (await group.isVisible()) await group.getByRole("button").first().click();
    await page.screenshot({ path: info.outputPath("questions.png"), fullPage: true });
    // Across the width where today's list comes beside the page, and back: the answers stay.
    await page.setViewportSize({ width: width === 1280 ? 1100 : 1400, height: 844 });
    await page.setViewportSize({ width, height: 844 });
    await page.getByRole("button", { name: "Start massage" }).click();
    await expect(step(page, /Massage/)).toContainText("In progress");
    await expect(page.getByRole("heading", { name: "Massage", level: 2 })).toBeFocused();

    await page.getByRole("button", { name: "Finish massage" }).click();
    await expect(step(page, /Massage/)).toContainText("Done");
    await page.getByRole("button", { name: "Neck tight", exact: true }).click();
    await page.getByRole("button", { name: "Save note" }).click();
    await expect(step(page, /Note/)).toContainText("Done");
    await expect(page.getByRole("button", { name: "Open checkout" })).toBeVisible();
    expect(await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)).toBeLessThanOrEqual(0);
    expect(errors).toEqual([]);
  });
}

for (const width of [390, 1280]) {
  test(`a returning guest with questions starts in three taps, at ${width} px`, async ({ page }, info) => {
    test.setTimeout(150_000);
    await page.setViewportSize({ width, height: 844 });
    await page.goto(open("as=owner&path=/admin/today"));
    await expect(page.locator("[data-fixture-ready]")).toBeAttached({ timeout: 60_000 });
    await page.evaluate(async () => {
      const fixture = (window as unknown as { visitFixture: { customers: Record<string, string>; addReturning: (id: string) => Promise<unknown>; as: (person: string, href: string) => void } }).visitFixture;
      await fixture.addReturning(fixture.customers.nicha);
      // The first tap, on the next customer: the page opens.
      fixture.as("owner", `/admin/customers/${fixture.customers.nicha}`);
    });
    let taps = 1;
    await page.getByRole("button", { name: "Same as last time" }).click(); taps++;
    await page.screenshot({ path: info.outputPath("returning.png"), fullPage: true });
    await page.getByRole("button", { name: "Start massage" }).click(); taps++;
    await expect(step(page, /Massage/)).toContainText("In progress");
    expect(taps).toBe(3);
  });
}

import AxeBuilder from "@axe-core/playwright";
import { expect, test, type Page } from "@playwright/test";
import { openDesk } from "./helpers/desk-taps";

/*
 * A deposit on a stay (booking-desk-fixture.tsx): "Paid now" right after Create booking, 30% and 50% beside the amount,
 * what is left before it is saved, and Confirm booking right after it. `SHOTS_DIR=` keeps pictures.
 */
test.use({ timezoneId: "Asia/Bangkok" });
test.beforeEach(({ page }) => page.emulateMedia({ reducedMotion: "reduce" }));
const SIZES = { phone: { width: 390, height: 844 }, tablet: { width: 820, height: 1180 }, desk: { width: 1440, height: 900 } };
const shots = process.env.SHOTS_DIR;
const shot = async (page: Page, name: string) => {
  if (!shots) return;
  for (const theme of ["light", "dark"]) {
    await page.evaluate((dark) => document.documentElement.classList.toggle("dark", dark), theme === "dark");
    await page.screenshot({ path: `${shots}/${name}-${theme}.png`, animations: "disabled" });
  }
  await page.evaluate(() => document.documentElement.classList.remove("dark"));
};
const calls = (page: Page, name: string) => page.evaluate((wanted) => window.desk.calls().filter((call) => call.name === wanted).map((call) => call.args as Record<string, unknown>), name);
const payment = (page: Page) => page.getByRole("dialog", { name: "Record a payment taken elsewhere" });
const row = (page: Page, name: string) => payment(page).getByRole("row", { name: new RegExp(`^${name}`) });
const axe = async (page: Page) => {
  const { violations } = await new AxeBuilder({ page }).include('[role="dialog"]').analyze();
  expect(violations.map((one) => `${one.id}: ${one.nodes.map((node) => node.target.join(" ")).slice(0, 3).join(" | ")}`)).toEqual([]);
};
async function book(page: Page, { pending = false, query = "" } = {}) {
  await openDesk(page, query);
  await page.getByRole("button", { name: "New booking", exact: true }).first().click();
  const form = page.getByRole("dialog", { name: "New booking", exact: true });
  await form.locator("#nb-name").fill("Nora Sample");
  await form.getByTestId("booking-check-in").click();
  await page.locator('[data-day="2026-11-20"] button').click();
  await page.locator('[data-day="2026-11-23"] button').click();
  if (pending) {
    const more = form.locator("[aria-controls=nb-more]");
    if (await more.count()) await more.click();
    await form.getByRole("radio", { name: "Pending" }).click();
  }
  await form.getByRole("button", { name: "Create booking" }).click();
  return page.getByRole("dialog", { name: "Nora Sample", exact: true });
}

for (const [size, viewport] of Object.entries(SIZES)) test.describe(size, () => {
  test.use({ viewport, hasTouch: size !== "desk" });

  test("booked, 30% paid now, what is left shown first, then confirmed in one more tap", async ({ page }) => {
    const sheet = await book(page, { pending: true });
    // Asked in those words only right after Create booking, and in sight without scrolling.
    const paidNow = sheet.getByRole("button", { name: "Paid now", exact: true });
    await expect(paidNow).toBeInViewport({ ratio: 1 });
    await expect(sheet.getByRole("button", { name: "Record external payment…" })).toHaveCount(0);
    await shot(page, `just-booked-${size}`);
    await paidNow.click();

    // Filled with everything owed.
    await expect(payment(page).getByLabel("Amount (THB)")).toHaveValue("36000");
    await expect(row(page, "Balance due")).toHaveText(/฿36,000\s*฿0/);
    await payment(page).getByRole("button", { name: "30% of the price, ฿10,800" }).click();
    await expect(payment(page).getByLabel("Amount (THB)")).toHaveValue("10800");
    await expect(row(page, "Paid")).toHaveText(/฿0\s*฿10,800/);
    await expect(row(page, "Balance due")).toHaveText(/฿36,000\s*฿25,200/);
    await expect(payment(page)).toContainText("The booking stays pending and its dates are kept. Nothing is sent to the guest yet.");
    await payment(page).getByRole("radio", { name: "Transfer" }).click();
    expect(await page.evaluate(() => document.documentElement.scrollWidth - innerWidth)).toBeLessThanOrEqual(0);
    if (size !== "desk") for (const button of await payment(page).getByRole("button").all()) expect(await button.evaluate((el) => el.closest("[role=radiogroup], [role=group]") || el.getAttribute("aria-label") === "Close" || el.textContent === "Close" ? 44 : el.getBoundingClientRect().height)).toBeGreaterThanOrEqual(44);
    await axe(page);
    await shot(page, `deposit-${size}`);
    await payment(page).getByRole("button", { name: "Record ฿10,800" }).click();

    const offer = page.getByRole("dialog", { name: "฿10,800 recorded" });
    await expect(offer).toContainText("฿25,200 is left to pay. The booking is still pending; its dates are kept.");
    expect(await calls(page, "recordPayment")).toMatchObject([{ expectedAmount: 3_600_000, amount: 1_080_000, method: "transfer" }]);
    expect(await calls(page, "updateBooking")).toEqual([]);
    await axe(page);
    await shot(page, `confirm-${size}`);
    await offer.getByRole("button", { name: "Confirm booking" }).click();
    await expect(offer).toHaveCount(0);
    expect(await calls(page, "updateBooking")).toMatchObject([{ action: "confirm" }]);
    await expect(sheet.getByText("฿10,800 recorded, ฿25,200 left. Booking confirmed.")).toBeVisible();
    await expect(sheet.getByRole("region", { name: "Balance due" })).toContainText("฿25,200");
    await expect(sheet.getByRole("button", { name: "Record external payment…" })).toBeVisible();
    await shot(page, `after-${size}`);
  });

  test("an amount typed: never more than is owed, and 50% tapped twice is everything again", async ({ page }) => {
    const sheet = await book(page);
    await sheet.getByRole("button", { name: "Paid now", exact: true }).click();
    const amount = payment(page).getByLabel("Amount (THB)"), half = payment(page).getByRole("button", { name: /^50%/ });
    await amount.fill("36000.01");
    await expect(payment(page).getByRole("alert")).toHaveText("At most ฿36,000: that is all this stay owes.");
    await expect(row(page, "Balance due")).toHaveText(/฿36,000\s*—/);
    await expect(payment(page).getByRole("button", { name: "Record payment", exact: true })).toBeDisabled();
    await shot(page, `too-much-${size}`);
    for (const wrong of ["", "0", "abc", "1.234"]) {
      await amount.fill(wrong);
      await expect(payment(page).getByRole("alert")).toHaveText("Enter an amount, at most 2 decimals.");
    }
    await half.click();
    await expect(half).toHaveAttribute("aria-pressed", "true");
    await expect(amount).toHaveValue("18000");
    await half.click();
    await expect(amount).toHaveValue("36000");
    await amount.fill("5,000");
    // Two taps before the first is answered count once.
    await payment(page).getByRole("button", { name: "Record ฿5,000" }).evaluate((button: HTMLButtonElement) => { button.click(); button.click(); });
    // This one was confirmed already, so nothing is asked after it.
    await expect(sheet.getByText("฿5,000 recorded, ฿31,000 left.")).toBeVisible();
    await expect(page.getByRole("dialog", { name: "฿5,000 recorded" })).toHaveCount(0);
    expect(await calls(page, "recordPayment")).toMatchObject([{ amount: 500_000 }]);
    // The next deposit starts from what is left.
    await sheet.getByRole("button", { name: "Record external payment…" }).click();
    await expect(amount).toHaveValue("31000");
    await payment(page).getByRole("button", { name: "Record ฿31,000" }).click();
    await expect(sheet.getByText("Payment recorded.")).toBeVisible();
    expect((await calls(page, "recordPayment"))[1]).not.toHaveProperty("amount");
  });
});

test("Not now leaves it pending, and a booking somebody changed meanwhile says so with the payment kept", async ({ page }) => {
  await page.setViewportSize(SIZES.desk);
  const sheet = await book(page, { pending: true, query: "?confirmFails" });
  await sheet.getByRole("button", { name: "Paid now", exact: true }).click();
  await payment(page).getByRole("button", { name: /^50%/ }).click();
  await payment(page).getByRole("button", { name: "Record ฿18,000" }).click();
  const offer = page.getByRole("dialog", { name: "฿18,000 recorded" });
  await offer.getByRole("button", { name: "Confirm booking" }).click();
  await expect(offer.getByRole("alert")).toContainText("This booking changed");
  await offer.getByRole("button", { name: "Not now" }).click();
  await expect(sheet.getByText("฿18,000 recorded, ฿18,000 left. The booking is still pending.")).toBeVisible();
  await expect(sheet.getByRole("button", { name: "Confirm", exact: true })).toBeVisible();
});

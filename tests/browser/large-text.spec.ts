import { expect, test, type Locator, type Page } from "@playwright/test";

/*
 * Text at twice its size on a 390 px phone (WCAG 1.4.4): no page scrolls sideways, and what the page is for is still
 * on the screen. Rows wrap; at normal size they are as they were.
 */
test.use({ viewport: { width: 390, height: 844 }, hasTouch: true });

async function open(page: Page, path: string, ready: (page: Page) => Locator) {
  test.setTimeout(120_000);
  await page.goto(`/tests/browser/${path}`);
  await ready(page).waitFor({ timeout: 90_000 });
  await page.addStyleTag({ content: "html { font-size: 200% !important }" });
  // Strips and the calendar measure themselves again after the text grew; before that everything still fits.
  await page.waitForTimeout(750);
}

/** The whole of it is between the left and right edge of the screen. */
async function acrossTheScreen(target: Locator) {
  await expect.poll(() => target.evaluate((element) => {
    const { left, right, width } = element.getBoundingClientRect();
    return width > 0 && left >= 0 && right <= window.innerWidth + 1;
  }), { message: `${target} is cut off` }).toBe(true);
}
const noSideways = (page: Page) => expect.poll(() => page.evaluate(() =>
  Math.max(document.documentElement.scrollWidth, document.body.scrollWidth) - document.documentElement.clientWidth)).toBe(0);
const button = (page: Page, name: string | RegExp) => page.getByRole("button", { name }).first();

test("staff calendar: New appointment", async ({ page }) => {
  await open(page, "booking-desk.html?view=staff", (page) => button(page, "New appointment"));
  await noSideways(page);
  await acrossTheScreen(button(page, "New appointment"));
});

test("hotel calendar: the ⋯ menu with the views, and New booking", async ({ page }) => {
  await open(page, "booking-desk.html", (page) => button(page, "More calendar tools"));
  await noSideways(page);
  await acrossTheScreen(button(page, "More calendar tools"));
  await acrossTheScreen(button(page, "New booking"));
});

test("a visit: the main button of the step", async ({ page }) => {
  await open(page, "customer-visit.html?switches=on&as=therapist&path=/admin/customers/nicha", (page) => button(page, "Save map"));
  await noSideways(page);
  await acrossTheScreen(button(page, "Save map"));
});

test("today's customers", async ({ page }) => {
  await open(page, "customer-visit.html?switches=on&as=owner&path=/admin/customers?scope=today", (page) => button(page, /^Link customer/));
  await noSideways(page);
  for (const link of await page.getByRole("button", { name: /^Link customer/ }).all()) await acrossTheScreen(link);
  await acrossTheScreen(button(page, "Withdraw consent or stop a link"));
});

test("checkout: View order and Cash, side by side or one above the other", async ({ page }) => {
  await open(page, "checkout.html?lines=3", (page) => button(page, /^View order/));
  await noSideways(page);
  const view = button(page, /^View order/), cash = button(page, /^Cash/);
  await acrossTheScreen(view);
  await acrossTheScreen(cash);
  const [a, b] = [(await view.boundingBox())!, (await cash.boundingBox())!];
  expect(a.x + a.width <= b.x + 1 || a.y + a.height <= b.y + 1, "Cash covers View order").toBe(true);
  for (const name of ["Orders", "More"]) await acrossTheScreen(button(page, new RegExp(`^${name}`)));
});

test("stock balances: the expired lots in words, not letters", async ({ page }) => {
  await open(page, "stock.html?path=/admin/stock/balances&as=owner&scenario=day", (page) => page.getByTestId("expired-lots-card"));
  await noSideways(page);
  const words = page.getByTestId("expired-lots-card").getByText(/^Expired/).first();
  expect((await words.boundingBox())!.width).toBeGreaterThan(90);
  await acrossTheScreen(button(page, /^Review 3 lots/));
});

test("guest booking: the steps", async ({ page }) => {
  await open(page, "guest-booking.html?header=1&path=/booking", (page) => button(page, "Continue"));
  await noSideways(page);
  await acrossTheScreen(button(page, "Continue"));
  // The header is several lines tall now: it stands above the page's title and scrolls away with the page.
  const bottom = (selector: string) => page.locator(selector).first().evaluate((element) => element.getBoundingClientRect().bottom);
  const title = page.getByRole("heading", { level: 1 });
  await page.evaluate(() => scrollTo({ top: 0, behavior: "instant" }));
  expect((await title.boundingBox())!.y).toBeGreaterThanOrEqual(await bottom("header"));
  await expect(title).toBeInViewport({ ratio: 1 });
  await page.evaluate(() => scrollTo({ top: 600, behavior: "instant" }));
  expect(await bottom("header")).toBeLessThan(0);
  // Each step's words are inside its own box.
  // The step buttons only: the header's round buttons reach 4px past their looks, to be 44px to a finger.
  expect(await page.locator("nav:not(header nav)").getByRole("button").evaluateAll((steps) => steps.filter((step) => step.scrollHeight > step.clientHeight + 1).map((step) => step.textContent))).toEqual([]);
});

/** An amount on one line: never "฿369," over "500". */
const inOnePiece = (target: Locator) => expect.poll(() => target.evaluate((element) => {
  const range = document.createRange();
  range.selectNodeContents(element);
  return new Set([...range.getClientRects()].map(({ top }) => Math.round(top / 10))).size;
}), { message: `${target} is broken over lines` }).toBe(1);

test("profitability: the figures in one piece", async ({ page }) => {
  await open(page, "profitability.html?scenario=notes", (page) => page.getByRole("heading", { name: "Profit in steps" }));
  await noSideways(page);
  for (const amount of ["฿369,500", "฿156,800", "฿207,000"]) await inOnePiece(page.getByText(amount, { exact: true }).first());
});

for (const [name, path, ready] of [
  ["dashboard", "marketing-dashboard.html?case=normal", "Results from tracked links"],
  ["one coupon", "marketing-coupons.html?scenario=results", "Summary"],
  ["affiliates", "marketing-affiliates.html?scenario=overview-search", "Referral partners"],
  ["payouts", "marketing-affiliates.html?scenario=payouts", "Affiliates"],
] as const) test(`marketing: ${name}`, async ({ page }) => {
  await open(page, path, (page) => page.getByRole("heading", { name: ready }).first());
  await noSideways(page);
});

test("marketing: a coupon's code stays whole beside its state", async ({ page }) => {
  await open(page, "marketing-coupons.html?scenario=list", (page) => page.getByText("SONGKRAN-15", { exact: true }).locator("visible=true").first());
  await noSideways(page);
  await inOnePiece(page.getByText("SONGKRAN-15", { exact: true }).locator("visible=true").first());
});

test("messages: what to do with the ones that wait, and the week of a stay", async ({ page }) => {
  await open(page, "notifications.html?path=/admin/settings&tab=notifications&state=on&line=on", (page) => button(page, "Pause guest messages"));
  await noSideways(page);
  for (const name of ["Stop and go back to the old emails", /^Don't send: /, /^Arrival day: /]) await acrossTheScreen(button(page, name));
  await button(page, /^Before arrival: /).click();
  await expect(page.getByRole("button", { name: /^Before arrival 3 days/ })).toBeFocused();
  await page.getByRole("tab", { name: "LINE" }).click();
  await expect(page.getByTestId("message-preview")).toContainText("/trip/sample");
  await noSideways(page);
});

test("checkout rules: a package's life and how its price is shared, each amount in one piece", async ({ page }) => {
  await open(page, "checkout-rules.html?path=/admin/settings&tab=checkoutRules", (page) => page.getByTestId("package-life"));
  await noSideways(page);
  for (const amount of ["฿5,400 paid", "฿3,240 kept", "฿5,267.49"]) {
    await inOnePiece(page.getByText(amount, { exact: true }));
    await acrossTheScreen(page.getByText(amount, { exact: true }));
  }
});

test("packages and vouchers: the search and the parts of a price", async ({ page }) => {
  await open(page, "packages-vouchers.html?packages=some", (page) => button(page, "Change Gold Wellness"));
  await noSideways(page);
  await acrossTheScreen(page.getByRole("textbox", { name: /^Find a sold voucher/ }));
  await button(page, "Change Gold Wellness").click();
  await acrossTheScreen(page.getByTestId("package-split").getByText("฿1,132.51"));
});

test("stock balances: an item's name in words, its number in one piece", async ({ page }) => {
  await open(page, "stock.html?path=/admin/stock/balances&as=lead", (page) => page.getByText("Lemongrass massage oil").first());
  await noSideways(page);
  expect((await page.getByText("Lemongrass massage oil").first().boundingBox())!.width).toBeGreaterThan(200);
  await inOnePiece(page.getByText("23 bottle", { exact: true }).first());
});

test("stock purchasing: an order's number beside nothing that covers it", async ({ page }) => {
  await open(page, "stock.html?path=/admin/stock/purchasing?tab%3Dorders&as=buyer", (page) => page.getByRole("link", { name: /^PO-/ }).first());
  await noSideways(page);
  await acrossTheScreen(page.getByRole("combobox", { name: "Order filter" }));
  await page.getByRole("link", { name: /^PO-/ }).first().click();
  await page.getByRole("tab", { name: "Receipts" }).waitFor();
  await noSideways(page);
});

test("stock suppliers: a name beside nothing that breaks it", async ({ page }) => {
  await open(page, "stock.html?path=/admin/stock/purchasing?tab%3Dsuppliers&as=buyer", (page) => button(page, "Edit Blue Coast Beverages"));
  await noSideways(page);
  await inOnePiece(page.getByText("Blue Coast Beverages", { exact: true }).first());
  await acrossTheScreen(button(page, "More about Blue Coast Beverages"));
});

test("stock count review: the title in words, and Approve on the screen", async ({ page }) => {
  await open(page, "stock.html?path=/admin/stock/counts&as=lead", (page) => page.getByRole("link", { name: "Review" }));
  await page.getByRole("link", { name: "Review" }).click();
  await acrossTheScreen(button(page, "Approve and adjust stock"));
  expect((await page.getByRole("heading", { name: /^Review count/ }).boundingBox())!.width).toBeGreaterThan(200);
  await noSideways(page);
});

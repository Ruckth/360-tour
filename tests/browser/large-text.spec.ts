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

test("chats: the tabs side by side, the guest's name, and what the guest last wrote above the reply box", async ({ page }) => {
  await open(page, "chats.html?path=/admin/chats", (page) => page.getByText("Anna Müller").first());
  await noSideways(page);
  const tabs = await page.getByRole("tablist", { name: "Chat queue" }).getByRole("tab").evaluateAll((all) => all.map((tab) => {
    const words = document.createRange();
    words.selectNodeContents(tab);
    return { left: words.getBoundingClientRect().left, right: words.getBoundingClientRect().right };
  }));
  expect(tabs).toHaveLength(3);
  for (const [index, tab] of tabs.slice(1).entries()) expect(tab.left).toBeGreaterThanOrEqual(tabs[index].right);
  const name = page.getByText("Anna Müller").first();
  expect(await name.evaluate((element) => element.scrollWidth <= element.clientWidth + 1), "the name is cut").toBe(true);
  await name.click();
  await expect(page.getByRole("button", { name: "Back to chats" })).toBeVisible();
  await noSideways(page);
  const last = page.getByText("Perfect, thank you! That's all I needed.").last();
  await expect(last).toBeInViewport({ ratio: 0.99 });
  const reply = page.getByRole("textbox", { name: "Type an admin reply" });
  await expect(reply).toBeInViewport({ ratio: 0.99 });
  expect((await last.boundingBox())!.y).toBeLessThan((await reply.boundingBox())!.y);
  await page.getByRole("button", { name: "Take over from AI" }).scrollIntoViewIfNeeded();
  await acrossTheScreen(page.getByRole("button", { name: "Take over from AI" }));
});

test("Ask AI: a card keeps its title in words and its amount whole", async ({ page }) => {
  await open(page, "ask-ai.html?chat=1&scenario=conversation", (page) => page.getByRole("group", { name: "Resume waiting email", exact: true }));
  await noSideways(page);
  const card = page.getByRole("group", { name: "Resume waiting email", exact: true });
  const title = (await card.getByRole("heading").boundingBox())!;
  expect(title.width, "the title breaks letter by letter").toBeGreaterThan(150);
  const edge = (await card.boundingBox())!, amount = (await card.getByText("฿1,234,567.89").boundingBox())!;
  expect(amount.x + amount.width).toBeLessThanOrEqual(edge.x + edge.width);
  // The message box does not cover the chat: it stands under it.
  expect((await page.getByRole("textbox").last().boundingBox())!.y).toBeGreaterThan(edge.y + edge.height);
});

test("customers: what the list shows in words beside Sort, and the heading clear of the buttons", async ({ page }) => {
  await open(page, "customer-visit.html?switches=off&as=owner&path=/admin/customers", (page) => button(page, /^Sort/));
  await noSideways(page);
  // Two lines at most, not one letter a line.
  const caption = page.locator("p").filter({ hasText: /^All customers · / });
  expect((await caption.boundingBox())!.height).toBeLessThan(100);
  await open(page, `customer-visit.html?switches=off&as=owner&path=${encodeURIComponent("/admin/customers?view=chase")}`, (page) => page.getByRole("heading", { name: "To chase" }));
  await noSideways(page);
  const heading = await page.getByRole("heading", { name: "To chase" }).evaluate((element) => {
    const words = document.createRange();
    words.selectNodeContents(element);
    const { right, bottom } = words.getBoundingClientRect();
    return { right, bottom };
  });
  for (const tool of await page.getByRole("heading", { name: "To chase" }).locator("xpath=..").getByRole("button").all()) {
    const box = (await tool.boundingBox())!;
    expect(box.x >= heading.right || box.y >= heading.bottom, "a button lies over the heading").toBe(true);
  }
});

test("a customer's details: Merge into another profile", async ({ page }) => {
  await open(page, "customer-profile.html?tab=details", (page) => button(page, "Merge into another profile"));
  await noSideways(page);
  await acrossTheScreen(button(page, "Merge into another profile"));
});

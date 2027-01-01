import AxeBuilder from "@axe-core/playwright";
import { expect, test, type Page } from "@playwright/test";

/* My pay on 4 January 2027: last month and this month, on a phone, a tablet and a computer. */
test.use({ timezoneId: "Asia/Bangkok" });
test.beforeEach(async ({ page }) => {
  await page.clock.setFixedTime(new Date("2027-01-04T10:00:00+07:00"));
});

async function open(page: Page, query = "", width = 390) {
  await page.setViewportSize({ width, height: 844 });
  await page.goto(`/tests/browser/my-pay.html${query}`);
  await page.locator("[data-fixture-ready]").waitFor();
  await expect(page.getByRole("heading", { name: "My pay" })).toBeVisible();
}

/** The page's sideways scroll, and every amount wider than the room it has. */
const cut = (page: Page) => page.evaluate(() => ({
  page: document.documentElement.scrollWidth - document.documentElement.clientWidth,
  amounts: [...document.querySelectorAll<HTMLElement>("main dd, main li span, [role=dialog] li span")]
    .filter((element) => element.textContent?.includes("฿") && element.getClientRects().length > 0 && element.scrollWidth > element.clientWidth + 1 && getComputedStyle(element).display !== "inline")
    .map((element) => element.textContent),
}));

for (const width of [320, 390, 820, 1440]) {
  test(`opens on last month until it is paid, with every amount whole, at ${width} px`, async ({ page }) => {
    await open(page, "", width);
    await expect(page.getByRole("tab", { name: "December" })).toHaveAttribute("aria-selected", "true");
    await expect(page.getByRole("list", { name: "December, where it stands" }).getByRole("listitem")).toHaveText([/^Counted, doneTo 31 Dec$/, /^Closed, done3 Jan 2027$/, /^Paid, not yetNot paid yet$/]);
    await expect(page.getByText("฿1,252,285.34")).toBeVisible();
    expect(await cut(page)).toEqual({ page: 0, amounts: [] });
    await page.getByRole("tab", { name: "January" }).click();
    await expect(page.getByText("January so far · 1–4 Jan")).toBeVisible();
    expect(await cut(page)).toEqual({ page: 0, amounts: [] });
  });
}

test("a month's lines say both dates, and which month a correction is from", async ({ page }) => {
  await open(page, "?last=paid");
  await expect(page.getByRole("tab", { name: "January" })).toHaveAttribute("aria-selected", "true");
  await page.getByRole("button", { name: /^Services/ }).click();
  const sheet = page.getByRole("dialog");
  await expect(sheet.getByText("Treatment 30 Dec, paid 2 Jan · #1311 · ฿1,600 · 10%")).toBeVisible();
  await expect(sheet.getByText("3 Jan · from December · #1207")).toBeVisible();
  expect(await cut(page)).toEqual({ page: 0, amounts: [] });
});

test("with text at twice its size on a phone, everything stays on the screen", async ({ page }) => {
  await open(page, "?last=paid");
  await page.addStyleTag({ content: "html{font-size:200%!important}" });
  const out = () => page.evaluate(() => [...document.querySelectorAll<HTMLElement>("main *, [role=dialog] *")].filter((one) => one.getClientRects().length > 0 && !one.closest("[role=tablist], [aria-hidden], .sr-only") && one.getBoundingClientRect().right > innerWidth + 1)
    .map((one) => `${one.tagName} "${(one.textContent ?? "").trim().slice(0, 40)}" to ${Math.round(one.getBoundingClientRect().right)}`));
  expect(await out()).toEqual([]);
  await page.getByRole("tab", { name: "December" }).click();
  await expect(page.getByText("December 2026")).toBeVisible();
  expect(await out()).toEqual([]);
});

test("rates are one line that opens", async ({ page }) => {
  await open(page, "?last=paid");
  const exception = page.getByText("Signature lemongrass and warm sea salt ritual");
  await expect(exception).toBeHidden();
  await page.getByText("My rates · Services 10%, products 10%").click();
  await expect(exception).toBeVisible();
  expect(await cut(page)).toEqual({ page: 0, amounts: [] });
});

test("someone who left sees their last month only", async ({ page }) => {
  await open(page, "?left");
  await expect(page.getByRole("tab")).toHaveCount(0);
  await expect(page.getByText("December 2026")).toBeVisible();
  await expect(page.getByText("Leaderboard")).toHaveCount(0);
});

for (const theme of ["", "&theme=dark"]) {
  test(`has no accessibility problems${theme ? ", dark" : ""}`, async ({ page }) => {
    await open(page, `?last=closed${theme}`);
    expect((await new AxeBuilder({ page }).analyze()).violations).toEqual([]);
    await page.getByRole("tab", { name: "January" }).click();
    await page.getByText("My rates ·").click();
    expect((await new AxeBuilder({ page }).analyze()).violations).toEqual([]);
  });
}

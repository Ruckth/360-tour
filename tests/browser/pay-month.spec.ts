import AxeBuilder from "@axe-core/playwright";
import { expect, test, type Page } from "@playwright/test";

/* The owner's month on 4 January 2027: December to check, close and pay, on a phone, a tablet and a computer. */
test.use({ timezoneId: "Asia/Bangkok" });
test.beforeEach(async ({ page }) => {
  await page.clock.setFixedTime(new Date("2027-01-04T10:00:00+07:00"));
});

async function open(page: Page, query = "", width = 390) {
  await page.setViewportSize({ width, height: 844 });
  await page.goto(`/tests/browser/pay-month.html${query}`);
  await page.locator("[data-fixture-ready]").waitFor();
  await expect(page.getByRole("list", { name: "By person" })).toBeVisible();
}
const people = (page: Page) => page.getByRole("list", { name: "By person" });
const row = (page: Page, name: string) => people(page).getByRole("listitem").filter({ hasText: name }).first();

/** The page's sideways scroll, and every amount wider than the room it has. */
const cut = (page: Page) => page.evaluate(() => ({
  page: document.documentElement.scrollWidth - document.documentElement.clientWidth,
  amounts: [...document.querySelectorAll<HTMLElement>("main dd, main li span, main p")]
    .filter((element) => /^[-+]?฿[\d,.]+$/.test(element.textContent?.trim() ?? "") && element.getClientRects().length > 0 && element.scrollWidth > element.clientWidth + 1 && getComputedStyle(element).display !== "inline")
    .map((element) => element.textContent),
}));

for (const width of [320, 390, 820, 1440]) {
  test(`opens on last month while it is open, every amount whole and split in its parts, at ${width} px`, async ({ page }) => {
    await open(page, "", width);
    await expect(page.getByRole("radio", { name: "December" })).toBeChecked();
    await expect(page.getByText("Staff pay has counted since 5 Dec, 03:00. 7 bills and visits paid earlier in December aren’t in these figures")).toBeVisible();
    await expect(page.getByRole("img", { name: "Kanya Srisuk-Wattanakul, ฿1,254,385.34: Salary ฿18,000, commission ฿1,235,761.89, bonus ฿1,123.45, deduction -฿500" })).toBeVisible();
    expect(await cut(page)).toEqual({ page: 0, amounts: [] });
    await row(page, "Bee Sukjai").getByRole("button").first().click();
    await expect(page.getByText("Commission includes -฿25 from November.")).toBeVisible();
    expect(await cut(page)).toEqual({ page: 0, amounts: [] });
    await page.getByRole("radio", { name: "January so far" }).click();
    await expect(page.getByText("January is open. It can be closed from 1 February.")).toBeVisible();
    await expect(page.locator("body")).toHaveAttribute("data-navigation", "/admin/staff/pay?month=2027-01");
  });
}

test("a month closed stays on screen, and is paid one person at a time", async ({ page }) => {
  await open(page);
  await page.getByRole("button", { name: "Use a confirm button instead" }).click();
  await page.getByRole("button", { name: "Close December", exact: true }).click();
  await expect(page.getByText("December is locked.")).toBeVisible();
  const tick = page.getByRole("button", { name: "Mark Bee paid" });
  const box = (await tick.boundingBox())!;
  expect([box.width, box.height]).toEqual([44, 44]);
  await tick.click();
  const ticked = page.getByRole("button", { name: "Paid 4 Jan. Mark Bee as not paid" });
  await expect(ticked).toBeVisible();
  await expect(page.getByText("1 of 5 marked paid; to reopen it, take that back first.")).toBeVisible();
  await page.getByTestId("toast").getByRole("button", { name: "Undo" }).click();
  await expect(tick).toBeVisible();
  // The wrong name, seen after the message and its Undo are gone: the tick itself asks and takes it back. The keyboard keeps its place.
  await tick.focus();
  await page.keyboard.press("Enter");
  await expect(ticked).toBeFocused();
  await page.getByRole("button", { name: "Mark Mali paid" }).click();
  await ticked.click();
  await page.getByRole("button", { name: "Not paid", exact: true }).click();
  await expect(tick).toBeFocused();
  for (const name of ["Kanya", "Bee", "Nok", "Fah"]) await page.getByRole("button", { name: `Mark ${name} paid` }).click();
  await expect(page.getByText("December is paid. Mark paid only records it; no money moved.")).toBeVisible();
  await expect(row(page, "Bee Sukjai").getByRole("img", { name: "Paid 4 Jan" })).toBeVisible();
  await expect(page.getByRole("heading", { name: "By person · December" })).toBeFocused();
});

test("one box tells people their pay was sent: off at first, kept for next time, and says who it can't reach", async ({ page }) => {
  await open(page, "?month=2026-12&last=closed");
  const box = page.getByRole("checkbox", { name: "Tell them December’s pay was sent" });
  await expect(box).not.toBeChecked();
  expect((await page.locator("label").filter({ has: box }).boundingBox())!.height).toBeGreaterThanOrEqual(44);
  await box.check();
  await expect(page.getByText("the month and a link to My pay, no amount. No LINE or email for Fah.")).toBeVisible();
  await page.getByRole("button", { name: "Mark Bee paid" }).click();
  await expect(page.getByText("Bee marked paid. They’ll be told.")).toBeVisible();
  expect(await cut(page)).toEqual({ page: 0, amounts: [] });
  await open(page, "?month=2026-12&last=closed");
  await expect(box).toBeChecked();
  await open(page, "?month=2026-12&last=closed&tell=off");
  await expect(page.getByRole("button", { name: "Mark Bee paid" })).toBeVisible();
  await expect(box).toHaveCount(0);
});

test("day pay is added only when it is confirmed", async ({ page }) => {
  await open(page);
  await row(page, "Mali Thongdee").getByRole("button").first().click();
  const form = page.getByRole("region", { name: "Mali’s day pay from the roster" });
  await expect(form.getByText("18 days on the roster, 2 off:")).toBeVisible();
  await expect(form.getByText("× ฿600 = ฿9,600")).toBeVisible();
  await form.getByRole("textbox").fill("15.5");
  await form.getByRole("button", { name: "Add day pay of ฿9,300" }).click();
  await expect(form).toBeHidden();
  await expect(row(page, "Mali Thongdee").getByRole("img", { name: "Mali Thongdee, ฿12,400: Salary ฿9,300, commission ฿3,100" })).toBeVisible();
});

test("the same bonus for several people is shown on each before it is added", async ({ page }) => {
  await open(page);
  await page.getByRole("button", { name: "Bonus for several" }).click();
  await page.getByRole("textbox", { name: "Amount" }).fill("1000");
  await page.getByRole("textbox", { name: "Payroll label" }).fill("New year");
  await page.getByRole("button", { name: "Extra shift" }).click();
  await page.getByRole("button", { name: "Everyone" }).click();
  const list = page.getByRole("list", { name: "Who gets it" });
  await expect(list.getByText("New year +฿1,000")).toHaveCount(5);
  await expect(list.getByText("฿1,254,385.34 → ฿1,255,385.34")).toBeVisible();
  expect(await cut(page)).toEqual({ page: 0, amounts: [] });
  await list.getByRole("button", { name: /^Fah/ }).click();
  await expect(page.getByText("4 people · ฿4,000 in all")).toBeVisible();
  await page.getByRole("button", { name: "Add to selected" }).click();
  await expect(row(page, "Kanya").getByText("฿1,255,385.34")).toBeVisible();
  await expect(row(page, "Fah").getByText("฿14,975")).toBeVisible();
});

test("a bonus half filled in asks before another month takes it away", async ({ page }) => {
  await open(page);
  await page.getByRole("button", { name: "Bonus for several" }).click();
  await page.getByRole("textbox", { name: "Amount" }).fill("1000");
  await page.getByRole("radio", { name: "January so far" }).click();
  await page.getByRole("button", { name: "Keep editing" }).click();
  await expect(page.getByRole("textbox", { name: "Amount" })).toHaveValue("1000");
  await page.getByRole("radio", { name: "January so far" }).click();
  await page.getByRole("button", { name: "Discard" }).click();
  await expect(page.getByText("January is open.")).toBeVisible();
  await expect(page.getByRole("textbox", { name: "Amount" })).toHaveCount(0);
});

test("with text twice as large, nothing sticks out of a phone's screen", async ({ page }) => {
  // The strip of tabs above scrolls by itself, and its overflow is its own.
  const out = () => page.evaluate(() => [...document.querySelectorAll<HTMLElement>("main *")].filter((one) => one.getClientRects().length > 0 && !one.closest("nav, [role=tablist], .sr-only") && one.getBoundingClientRect().right > innerWidth + 1)
    .map((one) => `${one.tagName} "${(one.textContent ?? "").trim().slice(0, 40)}" to ${Math.round(one.getBoundingClientRect().right)}`));
  await open(page);
  await page.addStyleTag({ content: "html{font-size:200%!important}" });
  await row(page, "Mali Thongdee").getByRole("button").first().click();
  await expect(page.getByRole("button", { name: /Add day pay/ })).toBeVisible();
  expect(await out()).toEqual([]);
  await page.getByRole("button", { name: "Bonus for several" }).click();
  await page.getByRole("textbox", { name: "Amount" }).fill("1000");
  await page.getByRole("button", { name: "Everyone" }).click();
  expect(await out()).toEqual([]);
});

for (const theme of ["", "&theme=dark"]) {
  test(`has no accessibility problems${theme ? ", dark" : ""}`, async ({ page }) => {
    await open(page, `?last=open${theme}`);
    await row(page, "Mali Thongdee").getByRole("button").first().click();
    expect((await new AxeBuilder({ page }).analyze()).violations).toEqual([]);
    await page.getByRole("button", { name: "Bonus for several" }).click();
    await page.getByRole("button", { name: "Everyone" }).click();
    expect((await new AxeBuilder({ page }).analyze()).violations).toEqual([]);
    await open(page, `?month=2026-12&last=closed${theme}`);
    expect((await new AxeBuilder({ page }).analyze()).violations).toEqual([]);
  });
}

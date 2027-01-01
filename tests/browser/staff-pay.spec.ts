import AxeBuilder from "@axe-core/playwright";
import { expect, test, type Page } from "@playwright/test";

/* Staff pay on 16 December 2026: the pay settings and one person's profile (staff-pay-fixture.tsx). */
test.use({ timezoneId: "Asia/Bangkok" });
test.beforeEach(async ({ page }) => {
  await page.clock.setFixedTime(new Date("2026-12-16T12:00:00+07:00"));
});

const PAGES = { levels: "?section=levels", "commission groups": "?section=groups", "level-up rules": "?section=rules", "a profile": "?page=profile&long" };
const openGroup = (page: Page) => page.getByRole("list", { name: "Commission groups" }).getByRole("button", { name: /^Therapist/ }).click();

async function open(page: Page, query: string, width = 390) {
  await page.setViewportSize({ width, height: 844 });
  await page.goto(`/tests/browser/staff-pay.html${query}`);
  await page.locator("[data-fixture-ready]").waitFor();
  await expect(page.getByRole("heading", { level: 2 }).or(page.getByRole("heading", { level: 3 })).or(page.getByRole("list")).first()).toBeVisible();
}

/** What sticks out of the screen to the right. */
const out = (page: Page) => page.evaluate(() => [...document.querySelectorAll<HTMLElement>("main *")]
  .filter((one) => one.getClientRects().length > 0 && !one.closest("[role=tablist], nav, [aria-hidden], .sr-only") && one.getBoundingClientRect().right > innerWidth + 1)
  .map((one) => `${one.tagName} "${(one.textContent ?? "").trim().slice(0, 40)}" to ${Math.round(one.getBoundingClientRect().right)}`));

for (const [name, query] of Object.entries(PAGES)) {
  for (const [width, size] of [[320, 100], [390, 100], [390, 200], [820, 100], [1440, 100]] as const) {
    test(`${name}: nothing sticks out at ${width} px, ${size}% text`, async ({ page }) => {
      await open(page, query, width);
      await page.addStyleTag({ content: `html{font-size:${size}%!important}` });
      if (name === "commission groups") {
        await openGroup(page);
        await expect(page.getByText("A package", { exact: true })).toBeVisible();
      }
      await expect.poll(() => out(page)).toEqual([]);
    });
  }

  for (const theme of ["", "&theme=dark"]) {
    test(`${name}: no accessibility problems${theme ? ", dark" : ""}`, async ({ page }) => {
      await open(page, query + theme);
      if (name === "commission groups") await openGroup(page);
      expect((await new AxeBuilder({ page }).analyze()).violations).toEqual([]);
    });
  }
}

test("a rate that is changed moves the worked examples before it is saved", async ({ page }) => {
  await open(page, PAGES["commission groups"]);
  await openGroup(page);
  await expect(page.getByText("10% of ฿1,514.02")).toBeVisible();
  await expect(page.getByText("฿151.40", { exact: true })).toBeVisible();
  await expect(page.getByText(/preview, not saved/)).toHaveCount(0);
  await page.getByRole("button", { name: /^(Raise|Increase).*services/i }).first().click();
  await expect(page.getByText(/preview, not saved/).first()).toBeVisible();
  await expect(page.getByText("฿151.40", { exact: true })).toHaveCount(0);
});

test("a profile counts the month against the same days of last month, in one list", async ({ page }) => {
  await open(page, "?page=profile");
  await expect(page.getByRole("heading", { name: "Commission in December" })).toHaveCount(1);
  await expect(page.getByText("vs the same days in November")).toBeVisible();
  for (const type of ["Services", "Products", "Packages & plans", "Prepaid sessions used"]) await expect(page.getByText(type, { exact: true })).toHaveCount(1);
});

for (const size of [100, 200]) test(`a rule's conditions are read in words on a phone, ${size}% text`, async ({ page }) => {
  await open(page, PAGES["level-up rules"]);
  await page.addStyleTag({ content: `html{font-size:${size}%!important}` });
  await page.getByRole("button", { name: /^Therapist → Senior/ }).click();
  const conditions = page.getByRole("list", { name: "Rule conditions" });
  for (const name of ["Service sales", "Rebook rate"]) {
    const words = conditions.getByText(name, { exact: true });
    const lines = await words.evaluate((one) => { const range = document.createRange(); range.selectNodeContents(one); return new Set([...range.getClientRects()].map((box) => Math.round(box.top))).size; });
    expect(lines).toBe(1);
  }
  expect(await out(page)).toEqual([]);
});

for (const size of [100, 200]) test(`a level-up waiting for the owner: whole and without accessibility problems, ${size}% text`, async ({ page }) => {
  await page.clock.setFixedTime(new Date("2027-01-04T10:00:00+07:00"));
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto("/tests/browser/pay-month.html?request=1");
  await page.addStyleTag({ content: `html{font-size:${size}%!important}` });
  await page.getByRole("button", { name: /Review/ }).click();
  const sheet = page.getByRole("dialog", { name: "Bee reached Senior" });
  await expect(sheet.getByRole("button", { name: "Hold to approve Senior" })).toBeVisible();
  await expect(sheet.getByText("฿15,000 → ฿18,000 a month")).toBeVisible();
  expect(await sheet.evaluate((one) => one.scrollWidth - one.clientWidth)).toBeLessThanOrEqual(0);
  expect((await new AxeBuilder({ page }).include("[role=dialog]").analyze()).violations).toEqual([]);
});

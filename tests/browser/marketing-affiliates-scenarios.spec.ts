import AxeBuilder from "@axe-core/playwright";
import { expect, test, type Page } from "@playwright/test";

// Each Affiliates scenario opens on its state (marketing-affiliates-screen.tsx); the key element is there,
// the page passes axe and nothing overflows a phone.
async function open(page: Page, scenario: string, width: number, theme = "light") {
  await page.setViewportSize({ width, height: 900 });
  await page.goto(`/tests/browser/marketing-affiliates.html?scenario=${scenario}&theme=${theme}`);
  await expect(page.locator("body")).toHaveAttribute("data-scenario-ready", scenario);
}
async function settled(page: Page, width: number) {
  expect((await new AxeBuilder({ page }).analyze()).violations).toEqual([]);
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width);
}
const reviewTab = (page: Page) => page.getByRole("tab", { name: /^Review/ });

for (const width of [390, 1180]) {
  test(`review-badge: the Review tab counts the referrals to decide, the first one open ${width}`, async ({ page }) => {
    await open(page, "review-badge", width);
    await expect(reviewTab(page)).toHaveAttribute("aria-selected", "true");
    await expect(reviewTab(page).locator('[data-slot="count-badge"]')).toHaveAttribute("data-count", "6");
    await expect(page.getByRole("button", { name: /BK-24117/ })).toHaveAttribute("aria-expanded", "true");
    // A two-claim row names its frozen pick; a row with money moved on it can't be ticked.
    await expect(page.getByRole("button", { name: /BK-24130/ })).toContainText("→ Somchai Tours");
    await expect(page.getByRole("button", { name: /BK-24102/ })).toContainText("Money moved");
    await expect(page.getByRole("checkbox", { name: "Select BK-24102" })).toHaveCount(0);
    // Folded below: the pre-picked credits and every credit.
    await expect(page.getByTestId("prepicked")).not.toHaveAttribute("open", "");
    await settled(page, width);
  });

  test(`review-bulk: two Busy device rows ticked under the bulk bar ${width}`, async ({ page }) => {
    await open(page, "review-bulk", width);
    const bar = page.getByRole("toolbar", { name: "Decide the ticked referrals" });
    await expect(bar).toContainText("2 selected");
    await expect(bar).toContainText("Busy device");
    await expect(bar.getByRole("button", { name: "Select all 3" })).toBeVisible();
    await expect(bar.getByRole("button", { name: "Allow 2 credits" })).toBeEnabled();
    await expect(bar.getByTestId("bulk-picks")).toHaveText("Allow 2 credits: Kata Beach Taxi ×2");
    // The third Busy device row can join; Select all takes it.
    await expect(page.getByRole("checkbox", { name: "Select BK-24126" })).not.toBeChecked();
    await settled(page, width);
    await bar.getByRole("button", { name: "Allow 2 credits" }).click();
    await expect(bar).toContainText("Add a reason");
  });

  test(`review-undo: the batch allowed, the Toast offers Undo, which brings both back ${width}`, async ({ page }) => {
    await open(page, "review-undo", width);
    const toast = page.locator('[data-slot="toast"]').filter({ hasText: "2 credits allowed" });
    await expect(toast).toBeVisible();
    await expect(reviewTab(page).locator('[data-slot="count-badge"]')).toHaveAttribute("data-count", "4");
    expect(JSON.parse((await page.locator("body").getAttribute("data-decided"))!)).toEqual({
      items: [{ creditId: "credit-24117", expectedRevision: 3 }, { creditId: "credit-24121", expectedRevision: 3 }],
      group: "device_limit", decision: "approved", reason: "Different guests",
    });
    await settled(page, width);
    await toast.getByRole("button", { name: "Undo" }).click();
    await expect(reviewTab(page).locator('[data-slot="count-badge"]')).toHaveAttribute("data-count", "6");
    await expect(page.getByRole("button", { name: /BK-24121/ })).toBeVisible();
  });

  test(`overview-search: typing filters the partners in place ${width}`, async ({ page }) => {
    await open(page, "overview-search", width);
    await expect(page.getByRole("searchbox", { name: "Find a partner" })).toHaveValue("van");
    await expect(page.getByRole("status").filter({ hasText: "1 of 6 partners" })).toBeVisible();
    await expect(page.getByRole("heading", { name: "Khun Wichai Van Service", level: 3 })).toBeVisible();
    await expect(page.getByRole("heading", { name: "Somchai Tours", level: 3 })).toHaveCount(0);
    // One way to add a partner: the header's Invite partner.
    await expect(page.getByRole("button", { name: "New partner", exact: true })).toHaveCount(0);
    await settled(page, width);
  });

  test(`invite: the sheet starts the partner active ${width}`, async ({ page }) => {
    await open(page, "invite", width);
    const sheet = page.getByRole("dialog");
    await expect(sheet.getByRole("switch", { name: "Active now" })).toBeChecked();
    await expect(sheet).toContainText("Their link works and sales earn from today.");
    // The full form stays one tap away: link name, properties, dates, notes.
    await expect(sheet.getByRole("button", { name: "Add without invite" })).toBeVisible();
    await settled(page, width);
    await sheet.getByRole("button", { name: "Make invite link" }).click();
    await expect(sheet.getByTestId("partner-invite-link")).toContainText("/partners/join/fixture-invite");
    expect(JSON.parse((await page.locator("body").getAttribute("data-saved"))!)).toMatchObject({ name: "Khun Prasert Airport Transfer", active: true });
  });

  test(`payouts: each partner row links to its own statement ${width}`, async ({ page }) => {
    await open(page, "payouts", width);
    const link = page.getByRole("link", { name: "Khun Wichai Van Service statement" });
    await expect(link).toHaveAttribute("href", "/admin/marketing/affiliates/statement/statement-wichai-van");
    await expect(link).toHaveAttribute("target", "_blank");
    await expect(page.getByText("This doesn't move money")).toHaveCount(0);
    // The 40(2) rule is one tip beside the amount, not a paragraph under the run.
    await expect(page.getByRole("button", { name: "About 40(2) withholding" })).toHaveCount(1);
    await settled(page, width);
  });
}

test("the dark theme passes axe on the bulk bar and the Toast", async ({ page }) => {
  await open(page, "review-undo", 390, "dark");
  await settled(page, 390);
});

for (const [scenario, count] of [["badge", "7"], ["badge-many", "99+"]] as const)
  test(`marketing nav ${scenario}: Affiliates carries the count and opens Review`, async ({ page }) => {
    await page.setViewportSize({ width: 390, height: 700 });
    await page.goto(`/tests/browser/marketing-nav.html?scenario=${scenario}&path=/admin/marketing/dashboard`);
    const affiliates = page.getByRole("link", { name: /^Affiliates/ });
    await expect(affiliates).toHaveAttribute("href", "/admin/marketing/affiliates?tab=review");
    await expect(affiliates.locator('[data-slot="count-badge"]')).toHaveAttribute("data-count", count);
    await expect(affiliates).toContainText("to decide");
    expect((await new AxeBuilder({ page }).analyze()).violations).toEqual([]);
  });

// A phone page stays the phone's width with the count showing. The badge's screen-reader label once
// escaped the scrolling section links and widened every marketing page to where Affiliates sits
// (584px on a 390px phone), so dialogs opened off screen.
test.describe("390px phone with the count showing", () => {
  test.use({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true });
  for (const scenario of ["badge", "badge-many"] as const)
    for (const section of ["dashboard", "affiliates"] as const)
      test(`marketing nav ${scenario} on ${section}: no wider than the phone`, async ({ page }) => {
        await page.goto(`/tests/browser/marketing-nav.html?scenario=${scenario}&path=/admin/marketing/${section}`);
        await expect(page.locator('[data-slot="count-badge"]')).toBeVisible();
        expect(await page.evaluate(() => ({ scroll: document.scrollingElement!.scrollWidth, inner: innerWidth }))).toEqual({ scroll: 390, inner: 390 });
      });

  test("the Review tab's count: no wider than the phone", async ({ page }) => {
    await page.goto("/tests/browser/marketing-affiliates.html?scenario=review-badge");
    await expect(page.locator("body")).toHaveAttribute("data-scenario-ready", "review-badge");
    await expect(reviewTab(page).locator('[data-slot="count-badge"]')).toBeVisible();
    expect(await page.evaluate(() => ({ scroll: document.scrollingElement!.scrollWidth, inner: innerWidth }))).toEqual({ scroll: 390, inner: 390 });
  });
});

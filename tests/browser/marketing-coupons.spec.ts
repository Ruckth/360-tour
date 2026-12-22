import AxeBuilder from "@axe-core/playwright";
import { expect, test, type Page } from "@playwright/test";

/*
 * Marketing › Coupons quick changes (marketing-coupons-fixture.tsx), one scenario per state:
 *   - list row menu: Copy link · QR card · Copy code · Pause · Extend · End today · Duplicate
 *   - Pause from the list is 2 taps with an Undo toast and no confirm (was 4 with a confirm)
 *   - the coupon page's Results / Test / History tabs, Duplicate prefilled, % → ฿, QR copy buttons
 * Set UX_MQ_A_SHOTS to a folder to keep screenshots.
 */

const PHONE = { width: 390, height: 844 };
const DESKTOP = { width: 1280, height: 860 };
const SHOTS = process.env.UX_MQ_A_SHOTS;

async function open(page: Page, scenario: string, size: { width: number; height: number } = DESKTOP) {
  await page.setViewportSize(size);
  await page.emulateMedia({ reducedMotion: "reduce" });
  await page.goto(`/tests/browser/marketing-coupons.html?scenario=${scenario}`);
  await page.locator("[data-fixture-ready]").waitFor();
}
const calls = async (page: Page) => JSON.parse((await page.locator("body").getAttribute("data-calls")) ?? "[]") as { name: string; args: Record<string, unknown> }[];
const shot = async (page: Page, name: string) => {
  if (SHOTS) await page.screenshot({ path: `${SHOTS}/${name}.png`, fullPage: true });
};
const noAxeViolations = async (page: Page) => {
  const axe = await new AxeBuilder({ page }).analyze();
  expect(axe.violations.map((v) => `${v.id}: ${v.nodes.map((n) => n.target.join(" ")).join(" | ")}`)).toEqual([]);
};

test("the list shows Net · 30 d next to each coupon", async ({ page }) => {
  await open(page, "list");
  await expect(page.getByRole("columnheader", { name: /Net · 30 d/ })).toBeVisible();
  const row = page.getByRole("row").filter({ hasText: "SONGKRAN-15" });
  await expect(row).toContainText("฿184,500");
  await expect(row).toContainText("10 paid");
  await expect(page.getByText("Codes guests use at checkout or reception.")).toBeVisible();
  await noAxeViolations(page);
  await shot(page, "coupons-list");
});

for (const [name, size] of [["desktop", DESKTOP], ["phone", PHONE]] as const) {
  test(`the row menu offers the frequent changes (${name})`, async ({ page }) => {
    await open(page, "menu", size);
    const menu = page.locator("[data-radix-popper-content-wrapper]").last();
    for (const item of ["Copy link", "QR card", "Copy code", "Pause", "Extend 7 days", "Extend 30 days", "End today", "Duplicate"]) {
      await expect(menu.getByRole("button", { name: item, exact: true })).toBeVisible();
    }
    await expect(menu.getByRole("button", { name: "Archive" })).toHaveCount(0);
    const width = await page.evaluate(() => document.documentElement.scrollWidth);
    expect(width, "no sideways scroll").toBeLessThanOrEqual(size.width);
    await shot(page, `coupons-menu-${name}`);
  });
}

test("Extend is off with its reason once the stay dates have ended", async ({ page }) => {
  await open(page, "stay-ended", PHONE);
  const menu = page.locator("[data-radix-popper-content-wrapper]").last();
  for (const item of ["Extend 7 days", "Extend 30 days"]) await expect(menu.getByRole("button", { name: new RegExp(`^${item}`) })).toBeDisabled();
  await expect(menu.getByText("Stay dates ended").first()).toBeVisible();
  await shot(page, "coupons-stay-ended");
});

test("Pause from the list undoes from the toast, without a confirm", async ({ page }) => {
  await open(page, "undo");
  const toast = page.getByTestId("toast");
  await expect(toast).toContainText("SONGKRAN-15 paused");
  await expect(page.getByRole("alertdialog")).toHaveCount(0);
  await expect(page.getByRole("row").filter({ hasText: "SONGKRAN-15" })).toContainText("Paused");
  await shot(page, "coupons-undo");
  await toast.getByRole("button", { name: "Undo" }).click();
  await expect(page.getByRole("row").filter({ hasText: "SONGKRAN-15" })).not.toContainText("Paused");
  expect((await calls(page)).map((call) => call.args)).toEqual([
    { couponId: "songkran15", status: "paused", expectedStatus: "active" },
    { couponId: "songkran15", status: "active", expectedStatus: "paused" },
  ]);
});

test("a toast slides in with the CSS keyframes, and appears at once with reduced motion", async ({ page }) => {
  const entrance = () => page.getByTestId("toast").locator("> div").evaluate((card) => getComputedStyle(card).animationName);
  await open(page, "undo");
  await page.emulateMedia({ reducedMotion: "no-preference" });
  expect(await entrance()).toBe("toast-in");
  await page.emulateMedia({ reducedMotion: "reduce" });
  expect(await entrance()).toBe("none");
});

test("the coupon page opens on Results: summary, ledger and refusals", async ({ page }) => {
  await open(page, "results");
  await expect(page.getByRole("tab", { name: "Results" })).toHaveAttribute("aria-selected", "true");
  const panel = page.getByRole("tabpanel");
  await expect(panel.getByRole("heading", { name: "Summary" })).toBeVisible();
  await expect(panel.getByRole("heading", { name: "Usage ledger" })).toBeVisible();
  await expect(panel.getByRole("button", { name: "What the states mean" })).toBeVisible();
  await expect(panel.getByText("Refused, last 30 days")).toBeVisible();
  // The header carries the frequent changes; the form is below them.
  const header = page.getByRole("group", { name: "Quick changes to SONGKRAN-15" });
  for (const control of ["Pause", "Extend", "QR card"]) await expect(header.getByRole("button", { name: control, exact: true })).toBeVisible();
  await expect(header.getByRole("button", { name: "More actions for SONGKRAN-15" })).toBeVisible();
  await noAxeViolations(page);
  await shot(page, "coupon-results");
});

test("Extend from the coupon page moves the close date and Undo restores it", async ({ page }) => {
  await open(page, "results");
  const header = page.getByRole("group", { name: "Quick changes to SONGKRAN-15" });
  await header.getByRole("button", { name: "Extend", exact: true }).click();
  await page.getByRole("button", { name: "Extend 7 days" }).click();
  // Its stays end Apr 30: the toast says booking moved, stays didn't.
  await expect(page.getByTestId("toast")).toHaveText(/SONGKRAN-15: Book until .*2027 · stays still end .*2027/);
  await expect(page.getByText("v3", { exact: true })).toBeVisible();
  await page.getByTestId("toast").getByRole("button", { name: "Undo" }).click();
  await expect(page.getByText("v4", { exact: true })).toBeVisible();
  expect((await calls(page)).map((call) => call.args.change)).toEqual([{ kind: "extend", days: 7 }, { kind: "restore", bookTo: "2027-01-15" }]);
});

test("the Test tab holds the quote test", async ({ page }) => {
  await open(page, "test");
  await expect(page.getByRole("tab", { name: "Test" })).toHaveAttribute("aria-selected", "true");
  await expect(page.getByRole("heading", { name: "Test a quote" })).toBeVisible();
  await shot(page, "coupon-test");
});

test("History links each link that suggests the coupon to Links & QR", async ({ page }) => {
  await open(page, "history");
  await expect(page.getByRole("heading", { name: "Versions" })).toBeVisible();
  await expect(page.getByRole("link", { name: "Open Lobby QR card on Links & QR" })).toHaveAttribute("href", "/admin/marketing/links?q=%2Flobby");
  await shot(page, "coupon-history");
});

test("Duplicate opens the builder prefilled, the code empty and focused", async ({ page }) => {
  await open(page, "duplicate");
  await expect(page.getByRole("heading", { name: "New coupon" })).toBeVisible();
  await expect(page.getByText("Based on SONGKRAN-15")).toBeVisible();
  // Its Dec 1 opening date has passed, so it isn't copied; the close date is.
  await expect(page.getByText(/Past dates cleared/)).toBeVisible();
  const code = page.getByRole("textbox", { name: "Code", exact: true });
  await expect(code).toHaveValue("");
  await expect(code).toBeFocused();
  await expect(page.getByRole("textbox", { name: "Discount", exact: true })).toHaveValue("15%");
  await expect(page.getByRole("button", { name: "15%", exact: true })).toHaveAttribute("aria-pressed", "true");
  await shot(page, "coupon-duplicate");
});

test("500 typed with % selected switches the unit to ฿ and says so", async ({ page }) => {
  await open(page, "switch", PHONE);
  await expect(page.getByText("Switched to ฿")).toBeVisible();
  await expect(page.getByRole("radio", { name: "Baht" })).toHaveAttribute("aria-checked", "true");
  await expect(page.getByRole("button", { name: "฿500", exact: true })).toHaveAttribute("aria-pressed", "true");
  await shot(page, "coupon-switch");
});

test("the QR card has copy buttons for the link and the code", async ({ page }) => {
  await open(page, "qr");
  const dialog = page.getByRole("dialog");
  await expect(dialog.getByRole("button", { name: /^Copy https?:\/\// })).toBeVisible();
  await expect(dialog.getByRole("button", { name: "Copy code SONGKRAN-15" })).toBeVisible();
  await shot(page, "coupon-qr");
});

test("a draft link's QR card says only Publish to download", async ({ page }) => {
  await open(page, "qr-draft");
  const dialog = page.getByRole("dialog");
  await expect(dialog.getByText("Publish to download.")).toBeVisible();
  await expect(dialog.getByRole("button", { name: "Publish", exact: true })).toBeVisible();
  await expect(dialog.getByRole("button", { name: "Print" })).toBeDisabled();
});

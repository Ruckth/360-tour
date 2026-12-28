import AxeBuilder from "@axe-core/playwright";
import { expect, test, type Page } from "@playwright/test";

/*
 * Marketing › Profitability's frequent finance tasks (profitability-fixture.tsx): a month's accounts
 * copied from the month before, unclassified spend that opens that month, and a visit's customer
 * identified inside its row; and what stands beside the figures while they are not complete. Set MARKETING_EVIDENCE to a folder to keep screenshots.
 */

const EVIDENCE = process.env.MARKETING_EVIDENCE;

async function open(page: Page, scenario: string, width: number, theme: "light" | "dark" = "light") {
  await page.setViewportSize({ width, height: width < 1024 ? 900 : 1000 });
  await page.emulateMedia({ reducedMotion: "reduce" });
  await page.goto(`/tests/browser/profitability.html?scenario=${scenario}${theme === "dark" ? "&theme=dark" : ""}`);
  await expect(page.locator("body[data-scenario-ready]")).toBeAttached();
}

async function expectFits(page: Page, width: number, label: string) {
  expect.soft(await page.evaluate(() => document.documentElement.scrollWidth), "page scroll width").toBeLessThanOrEqual(width);
  const { violations } = await new AxeBuilder({ page }).analyze();
  expect.soft(violations.map((v) => `${v.id}: ${v.nodes.map((n) => n.target.join(" ")).slice(0, 3).join(" | ")}`), `axe (${label})`).toEqual([]);
}

async function shot(page: Page, name: string) {
  if (EVIDENCE) await page.screenshot({ path: `${EVIDENCE}/profitability-${name}.png`, fullPage: true });
}

for (const width of [390, 1440]) {
  for (const theme of ["light", "dark"] as const) {
    test(`a month without accounts opens on Monthly accounts with last month copied (${width}px, ${theme})`, async ({ page }) => {
      await open(page, "finance-copy", width, theme);
      await expect(page.getByLabel("Accounting month")).toHaveValue("2026-11");
      await expect(page.getByRole("status").filter({ hasText: "Copied from Oct 2026. Check the figures, then confirm." })).toBeVisible();
      await expect(page.getByLabel("Operating overhead (฿)")).toHaveValue("186400");
      await expect(page.getByLabel("Other expenses (฿)")).toHaveValue("24350");
      await expect(page.getByLabel("Income tax (฿)")).toHaveValue("31200");
      await expect(page.getByLabel("Other income (฿)")).toHaveValue("8600");
      await expect(page.getByText("3 selected for service acquisition · 1 outside the service business")).toBeVisible();
      // Copying never confirms for you: the tick and Confirm are still needed.
      await expect(page.getByRole("checkbox", { name: /I have included all/ })).not.toBeChecked();
      await expectFits(page, width, `finance-copy ${width} ${theme}`);
      await shot(page, `finance-copy-${width}-${theme}`);
    });
  }
}

test("confirming the copied month sends last month's figures and classes for November", async ({ page }) => {
  await open(page, "finance-copy", 1440);
  await page.getByRole("checkbox", { name: /I have included all/ }).check();
  await page.getByRole("button", { name: "Confirm monthly accounts" }).click();
  await expect.poll(async () => JSON.parse(await page.locator("body").getAttribute("data-record-month") ?? "{}")).toMatchObject({
    month: "2026-11", expected: null,
    overhead: 18_640_000, otherExpenses: 2_435_000, tax: 3_120_000, otherIncome: 860_000,
    campaignIds: ["c-fb-nov", "c-google-brand", "c-line-oa"], excludedCampaignIds: ["c-lobby-qr"],
  });
});

test("Finance inputs opens on the month without accounts, and the unclassified spend line opens it too", async ({ page }) => {
  await open(page, "finance", 1440);
  await expect(page.getByLabel("Accounting month")).toHaveValue("2026-11");
  await expect(page.getByRole("button", { name: "Copy last month" })).toBeVisible();
  await expect(page.getByText("Classes start from Oct 2026.")).toBeVisible();
  await page.getByRole("button", { name: "Close finance inputs" }).click();
  const unclassified = page.getByRole("status").filter({ hasText: "Unclassified campaign spend" });
  await expect(unclassified).toContainText("฿12,450");
  await unclassified.getByRole("button", { name: "Classify in Nov 2026" }).click();
  await expect(page.getByRole("heading", { name: "Service finance inputs" })).toBeFocused();
  await expect(page.getByLabel("Accounting month")).toHaveValue("2026-11");
});

for (const width of [390, 1440]) {
  test(`a visit's customer is identified inside its row, best match first (${width}px)`, async ({ page }) => {
    await open(page, "identify", width);
    const editor = page.locator('[data-slot="customer-assignment"]');
    await expect(editor.getByRole("heading", { name: "Identify customer for SPA-2611-0142" })).toBeVisible();
    // The editor sits in the visit's own row, right under it.
    const row = page.getByRole("row").filter({ has: page.getByRole("button", { name: "Identify customer" }) }).first();
    await expect(row.getByRole("button", { name: "Identify customer" })).toHaveAttribute("aria-expanded", "true");
    const choices = editor.getByRole("radio");
    await expect(choices).toHaveCount(2);
    await expect(choices.first()).toBeChecked();
    await expect(editor.getByText("Same phone")).toBeVisible();
    await expect(editor.getByText("Similar name")).toBeVisible();
    await expectFits(page, width, `identify ${width}`);
    await shot(page, `identify-${width}`);
    await editor.getByRole("button", { name: "Confirm customer" }).click();
    await expect.poll(async () => JSON.parse(await page.locator("body").getAttribute("data-identify-customer") ?? "{}")).toEqual({
      appointmentId: "appt-2611-0142", expected: null, customerId: "cust-natthaya",
    });
    await expect(editor).toHaveCount(0);
  });
}

test("with no matching profile, the editor points to where profiles are made", async ({ page }) => {
  await open(page, "identify-new", 1440);
  const editor = page.locator('[data-slot="customer-assignment"]');
  await expect(editor.getByText("No matching profile.")).toBeVisible();
  await expect(editor.getByRole("link", { name: "Add the profile in Customers" })).toHaveAttribute("href", "/admin/customers");
  await expect(editor.getByRole("button", { name: "Confirm customer" })).toBeDisabled();
  // Once the profile exists, a search finds it in the same editor.
  await editor.getByRole("searchbox").fill("Natthaya");
  await expect(editor.getByRole("radio")).toHaveCount(2);
  await expect(editor.getByText("No matching profile.")).toHaveCount(0);
  await expectFits(page, 1440, "identify-new");
  await shot(page, "identify-new-1440");
});

for (const width of [390, 1440]) {
  for (const theme of ["light", "dark"] as const) {
    test(`no figures are shown before every past visit is added up (${width}px, ${theme})`, async ({ page }) => {
      await open(page, "filling", width, theme);
      await expect(page.getByText("Getting your figures ready.")).toBeVisible();
      await expect(page.getByText("฿", { exact: false })).toHaveCount(0);
      await expect(page.getByText("Updating report…")).toHaveCount(0);
      await expectFits(page, width, `filling ${width} ${theme}`);
      await shot(page, `filling-${width}-${theme}`);
      await page.getByRole("button", { name: "Check again" }).click();
      await expect(page.getByText("Getting your figures ready.")).toHaveCount(0);
      await expect(page.getByRole("heading", { name: "Service profitability" }).or(page.getByText("Gross profit").first()).first()).toBeVisible();
      await shot(page, `ready-${width}-${theme}`);
    });

    test(`names what is not counted and what was corrected (${width}px, ${theme})`, async ({ page }) => {
      await open(page, "notes", width, theme);
      const late = page.getByRole("status").filter({ hasText: "2 visits and fees are not up to date" });
      await expect(late).toContainText("Traditional Thai massage · 90 min, Order #142");
      const fixes = page.getByRole("status").filter({ hasText: "2 figures were corrected" });
      await expect(fixes.getByRole("listitem")).toHaveCount(2);
      await expect(fixes).toContainText("Order #97, ฿500 → ฿0");
      await expectFits(page, width, `notes ${width} ${theme}`);
      await shot(page, `notes-${width}-${theme}`);
    });
  }

  test(`says that visits are being added, and the note goes by itself (${width}px)`, async ({ page }) => {
    await open(page, "updating", width);
    const note = page.getByRole("status").filter({ hasText: "Figures are being updated" });
    await expect(note).toContainText("3 visits and fees changed a moment ago and are being added now.");
    await expectFits(page, width, `updating ${width}`);
    await shot(page, `updating-${width}`);
    await expect(note).toHaveCount(0, { timeout: 10_000 });
  });
}

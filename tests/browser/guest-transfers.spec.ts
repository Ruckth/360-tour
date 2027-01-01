import { expect, test, type Page } from "@playwright/test";

/* A stay paid by bank transfer, as the guest and staff see it (guest-transfers-fixture.tsx). */
test.use({ timezoneId: "Asia/Bangkok" });
const SIZES = { phone: { width: 390, height: 844 }, computer: { width: 1280, height: 900 } };
const shots = process.env.GUEST_TRANSFER_SHOTS;
const NOW = new Date("2026-11-12T10:00:00+07:00");
const open = async (page: Page, query: string) => {
  await page.clock.setFixedTime(NOW);
  await page.goto(`/tests/browser/guest-transfers.html?${query}`);
};

for (const [size, viewport] of Object.entries(SIZES)) test.describe(size, () => {
  test.use({ viewport, hasTouch: size === "phone" });

  /** Nothing scrolls sideways and, on a phone, everything in `scope` is big enough for a finger. */
  const look = async (page: Page, name: string, scope = "main", fullPage = true) => {
    expect(await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth)).toBeLessThanOrEqual(0);
    if (size === "phone") expect(await page.locator(scope).locator("button:visible, a:visible, input:visible").evaluateAll((all) =>
      all.filter((one) => one.getBoundingClientRect().height < 43.5 && !one.closest("label")).map((one) => `${one.textContent || one.id} ${Math.round(one.getBoundingClientRect().height)}`))).toEqual([]);
    if (shots) await page.screenshot({ path: `${shots}/${name}-${size}.png`, fullPage, animations: "disabled" });
  };

  test("Today names each guest who says the money is sent, and how long they wait", async ({ page }) => {
    await open(page, "view=today&path=/admin");
    const rows = page.getByRole("region", { name: "Waiting for you" }).getByRole("link", { name: /Check the bank/ });
    await expect(rows).toHaveText([/฿12,000 from Mina.*waiting 1 day/, /฿28,900 from Theo.*waiting 40 minutes/]);
    await expect(rows.first()).toHaveAttribute("href", "/admin/transfers?check=check1");
    await look(page, "today", 'section[aria-label="Waiting for you"]');
  });

  test("a short transfer is recorded as part paid, with what is left", async ({ page }) => {
    await open(page, "view=transfers&check=check1&path=/admin/transfers");
    const check = page.locator("[data-check]").filter({ hasText: "MIN-2611" });
    await expect(check).toContainText("waiting 1 day");
    // The line to look for, as it stands on the statement.
    await expect(check.locator("[data-statement-line] mark")).toHaveText(["11 Nov, 08:00 or later", "฿12,000.00"]);
    await expect(page.getByText("Money to resolve")).toHaveCount(0);
    await look(page, "transfers");
    await check.getByRole("button", { name: "Money found" }).click();
    await check.locator("#credit-check1").fill("FT 2611-0001");
    await check.locator("#amount-check1").fill("10000");
    await expect(check).toContainText("฿2,000.00 is left to pay");
    await look(page, "short");
    await check.getByRole("button", { name: "Record ฿10,000.00 as part paid" }).click();
    await expect(page.getByText("Part paid ฿10,000.00 · ฿2,000.00 left")).toBeVisible();
    await look(page, "part-paid");
    // One zero too many: the amount is put right on the same row.
    await page.getByRole("button", { name: "Correct amount" }).click();
    await page.getByLabel("Amount that really arrived (THB)").fill("1000");
    await page.getByLabel("What was wrong").fill("One zero too many");
    await expect(page.getByText(/฿11,000.00 is left to pay.*FT 2611-0001 stays the same/)).toBeVisible();
    await page.getByLabel("Amount that really arrived (THB)").evaluate((field) => field.scrollIntoView({ block: "start", behavior: "instant" }));
    await look(page, "correct", "main", false);
    await page.getByRole("button", { name: "Correct to ฿1,000.00" }).click();
    await expect(page.getByText("Part paid ฿1,000.00 · ฿11,000.00 left")).toBeVisible();
    await look(page, "corrected");
  });

  test("355: card has its own switch and test, and a test key on the live site says so", async ({ page }) => {
    await open(page, "view=settings&card=trial&path=/admin/settings");
    await expect(page.getByRole("switch", { name: "Offer card to guests" })).toBeChecked();
    await expect(page.getByTestId("card-trial")).toContainText("owner@example.com");
    await expect(page.getByText(/Offer card to all guests/)).toBeVisible();
    await look(page, "card-trial", "main", false);
    await open(page, "view=settings&card=refused&path=/admin/settings");
    await expect(page.getByTestId("stripe-test-mode")).toContainText("guests on the live site cannot pay by card or Thai QR");
    await expect(page.getByRole("switch", { name: "Offer card to guests" })).toBeDisabled();
    await look(page, "card-test-mode", "main", false);
  });

  test("355: a stay nobody can pay online asks the guest to get in touch", async ({ page }) => {
    await open(page, "view=pay&guest=none");
    await expect(page.getByTestId("no-online-pay")).toHaveText("Online payment isn't available right now. Contact us and we'll help you pay.");
    await expect(page.getByRole("link", { name: "Contact" })).toBeVisible();
    await expect(page.getByRole("button", { name: /pay/i })).toHaveCount(0);
    await look(page, "no-online-pay");
  });

  test("an approval that ran out stays with who asked and for what", async ({ page }) => {
    await open(page, "view=today&path=/admin");
    if (size === "phone") await page.locator("[data-admin-menu]").click();
    await page.getByRole("button", { name: /approval/i }).filter({ visible: true }).first().click();
    const panel = page.getByRole("dialog").filter({ hasText: "Guest waited 40 minutes" });
    await expect(panel).toContainText("Bill 1042");
    await expect(panel).toContainText(/nok/i);
    await look(page, "missed", '[role="dialog"]', false);
  });

  test("the guest sends a transfer and reads that the dates are kept", async ({ page }) => {
    await open(page, "view=pay");
    await expect(page.getByTestId("pay-amount-due")).toContainText("฿12,000");
    await look(page, "pay", "main, #root");
    await open(page, "view=pay&guest=sent");
    await expect(page.getByText(/Your dates are held until we answer/)).toBeVisible();
    await look(page, "sent", "main, #root");
    await open(page, "view=pay&guest=part");
    await expect(page.getByTestId("pay-amount-due")).toContainText("฿2,000");
    await look(page, "part", "main, #root");
  });

  test("Guest payments: a colleague's bank name and mine are both shown before saving", async ({ page }) => {
    await open(page, "view=settings&path=/admin/settings");
    const bank = page.getByLabel("Bank", { exact: true });
    await expect(bank).toHaveValue("Sample Bank");
    await look(page, "settings");
    await bank.fill("My Bank");
    await page.evaluate(() => window.dispatchEvent(new Event("fixture-settings-saved")));
    await expect(page.getByTestId("gp-conflict")).toContainText("Another Bank");
    await expect(bank).toHaveValue("My Bank");
    await look(page, "settings-conflict");
    await page.getByRole("button", { name: "Use the saved one" }).click();
    await expect(bank).toHaveValue("Another Bank");
  });
});

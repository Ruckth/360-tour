import { expect, test, type Page } from "@playwright/test";

/*
 * Receipts, tax invoices, credit notes and invoices on the customer visit fixture: made in the panel from the
 * app's own Convex functions, printed, sent, and opened by the customer.
 */
const open = (path: string, more = "switches=tax") => `/tests/browser/customer-visit.html?path=${encodeURIComponent(path)}&${more}`;
const panel = (page: Page) => page.getByRole("dialog");
const paper = (page: Page) => page.getByTestId("paper");
const TAX_ID = "0105561000003";

/** What the printer would get: the mark on the paper and the page size at that moment. */
async function catchPrints(page: Page) {
  await page.addInitScript(() => {
    const prints: { mark: string | null; css: string }[] = [];
    Object.assign(window, { prints });
    window.print = () => {
      prints.push({ mark: document.querySelector("[data-testid=paper-mark]")?.textContent ?? null, css: [...document.querySelectorAll("style")].map((style) => style.textContent).join("") });
      window.dispatchEvent(new Event("afterprint"));
    };
  });
  return () => page.evaluate(() => (window as unknown as { prints: { mark: string | null; css: string }[] }).prints);
}
/** Client navigation inside the fixture keeps its database. */
const go = (page: Page, person: string, href: string) => page.evaluate(([who, to]) => (window as unknown as { visitFixture: { as(person: string, href: string): void } }).visitFixture.as(who, to), [person, href]);
async function realCompany(page: Page, sameDatabase = false) {
  if (sameDatabase) await go(page, "owner", "/admin/customers/settings?tab=receipts");
  else await page.goto(open("/admin/customers/settings?tab=receipts"));
  await page.getByRole("button", { name: "Edit company details" }).click();
  await page.getByLabel(/Tax ID/).fill(TAX_ID);
  await panel(page).getByRole("button", { name: /^Save/ }).click();
  await expect(page.getByText("Tax ID 0 1055 61000 00 3").first()).toBeVisible();
}
async function noSideScroll(page: Page) {
  expect(await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)).toBeLessThanOrEqual(0);
  for (const box of await page.locator("[data-testid=paper], [role=dialog]").all()) expect(await box.evaluate((element) => element.scrollWidth - element.clientWidth)).toBeLessThanOrEqual(1);
}

test("Settings, Receipts: the company, the paper and the words, with a sample that follows", async ({ page }) => {
  await page.goto(open("/admin/customers/settings?tab=receipts"));
  await expect(page.getByText("Tax invoices can’t be made yet.", { exact: false })).toBeVisible({ timeout: 20_000 });
  await expect(paper(page)).toHaveAttribute("data-paper", "a4");
  await page.getByRole("radio", { name: "80 mm" }).click();
  await expect(paper(page)).toHaveAttribute("data-paper", "80");
  await page.getByLabel("Words at the bottom").fill("Thank you. See you again.");
  await expect(paper(page)).toContainText("Thank you. See you again.");
  await page.getByRole("button", { name: "Save", exact: true }).click();
  await expect(page.getByTestId("toast").filter({ hasText: "Receipt settings saved." })).toBeVisible();
  await go(page, "owner", "/admin/customers/settings?tab=receipts");
  await expect(page.getByLabel("Words at the bottom")).toHaveValue("Thank you. See you again.");
  await expect(paper(page)).toHaveAttribute("data-paper", "80");
  for (const width of [390, 768, 1280]) { await page.setViewportSize({ width, height: 900 }); await noSideScroll(page); }
});

test("a receipt becomes a tax invoice for a company, prints once as the original, and a correction and a credit note follow", async ({ page }) => {
  const prints = await catchPrints(page);
  await realCompany(page);
  await go(page, "owner", "/admin/papers/lin");
  await page.locator("[data-kind=receipt]").first().click();
  await expect(paper(page)).toContainText("Not a tax invoice");
  // The browser's own print command prints what is on screen: a copy.
  await expect(page.getByTestId("paper-mark")).toHaveText("สำเนา Copy");
  await panel(page).getByRole("button", { name: "Make a tax invoice" }).click();
  await panel(page).getByRole("button", { name: "Company", exact: true }).click();
  await panel(page).getByLabel("Tax ID, 13 digits").fill("0105561000004");
  await expect(panel(page).getByText("This tax ID is not right.", { exact: false })).toBeVisible();
  await panel(page).getByLabel("Tax ID, 13 digits").fill("0 1055 61000 00 3");
  await panel(page).getByLabel("Company name").fill("Sample Trading Co., Ltd.");
  await panel(page).getByLabel("Address").fill("1 Sample Road, Bangkok 10110");
  await panel(page).getByRole("button", { name: "Save company" }).click();
  await expect(panel(page).getByTestId("paper-company")).toContainText("Sample Trading Co., Ltd.");
  await panel(page).getByRole("button", { name: "Make tax invoice" }).click();
  await expect(paper(page)).toContainText("T2026-00000-000001");
  await expect(paper(page)).toContainText("ใบกำกับภาษี");
  await expect(paper(page)).not.toContainText("Not a tax invoice");

  await panel(page).getByRole("button", { name: "Print", exact: true }).click();
  await panel(page).getByRole("button", { name: "Print a copy" }).click();
  await expect.poll(async () => (await prints()).map((print) => print.mark)).toEqual(["ต้นฉบับ Original", "สำเนา Copy"]);
  expect((await prints())[0].css).toContain("size: A4");

  await panel(page).getByRole("button", { name: "Fix the name or address" }).click();
  await panel(page).getByRole("button", { name: "Edit" }).click();
  await panel(page).getByLabel("Address").fill("2 Sample Road, Bangkok 10110");
  await panel(page).getByRole("button", { name: "Save company" }).click();
  await panel(page).getByRole("button", { name: "Wrong address" }).click();
  await panel(page).getByRole("button", { name: "Make the new paper" }).click();
  await expect(paper(page)).toContainText("T2026-00000-000002");
  await expect(paper(page)).toContainText("2 Sample Road");
  await panel(page).getByRole("button", { name: /Open T2026-00000-000001/ }).click();
  // The first one keeps the address it was given out with.
  await expect(paper(page)).toContainText("1 Sample Road");
  await expect(page.getByTestId("paper-over")).toBeVisible();
  await panel(page).getByRole("button", { name: "Close" }).click();

  // Giving money back on a tax invoice makes its credit note by itself.
  await page.getByRole("button", { name: "Give back ฿500" }).click();
  await page.locator("[data-kind=creditNote]").click();
  await expect(paper(page)).toContainText("CN2026-00000-000001");
  await expect(paper(page)).toContainText("T2026-00000-000002");
  await expect(paper(page)).toContainText("฿500.00");
  await noSideScroll(page);

  // Fixing the invoice now takes its credit note along, after saying so once.
  await panel(page).getByRole("button", { name: /Open T2026-00000-000002/ }).click();
  await panel(page).getByRole("button", { name: "Fix the name or address" }).click();
  await expect(panel(page).getByText("CN2026-00000-000001 is replaced by a new credit note for ฿500.00")).toBeVisible();
  await page.setViewportSize({ width: 390, height: 844 });
  await noSideScroll(page);
  await panel(page).getByRole("button", { name: "Wrong name" }).click();
  await panel(page).getByRole("button", { name: "Make both papers" }).click();
  await expect(paper(page)).toContainText("T2026-00000-000003");
  await panel(page).getByRole("button", { name: "Close" }).click();
  await expect(page.locator("[data-kind=creditNote][data-status=issued]")).toHaveText(/CN2026-00000-000002/);

  // A cancelled credit note stays on the owner's list until someone says it isn't needed.
  await page.locator("[data-kind=creditNote][data-status=issued]").click();
  await expect(paper(page)).toContainText("T2026-00000-000003");
  await panel(page).getByRole("button", { name: "Cancel this paper" }).click();
  await panel(page).getByRole("button", { name: "Wrong details" }).click();
  await panel(page).getByRole("button", { name: "Cancel this paper" }).click();
  await expect(page.getByTestId("paper-over")).toBeVisible();
  await go(page, "owner", "/admin/customers/settings?tab=receipts");
  await expect(page.getByText("1 paper needs attention")).toBeVisible();
  await noSideScroll(page);
  await page.getByRole("button", { name: "Open", exact: true }).click();
  await expect(panel(page).getByRole("button", { name: "Make a credit note" })).toBeVisible();
  await panel(page).getByRole("button", { name: "No credit note needed" }).click();
  await panel(page).getByRole("button", { name: "Agreed with the accountant" }).click();
  await panel(page).getByRole("button", { name: "No credit note needed" }).click();
  await expect(panel(page).getByText("No credit note needed: Agreed with the accountant.", { exact: false })).toBeVisible();
  await panel(page).getByRole("button", { name: "Close" }).click();
  await expect(page.getByText("needs attention")).toHaveCount(0);
});

test("papers of a sale nobody is named on are found under its receipt, by someone who may open every customer", async ({ page }) => {
  await realCompany(page);
  await go(page, "owner", "/admin/papers/nicha");
  const nobody = page.getByRole("button", { name: "Nobody paid by name" }), receipt = `/admin/receipt/${await nobody.getAttribute("data-order")}`;
  await nobody.click();
  const papers = page.getByRole("region", { name: "Papers without a customer" });
  await papers.getByRole("button", { name: /^Receipt/ }).click();
  await expect(paper(page)).toContainText("Walk-in customer");
  await expect(panel(page).getByRole("button", { name: "Print", exact: true })).toBeEnabled();
  await expect(panel(page).getByRole("button", { name: "Send", exact: true })).toBeEnabled();
  await expect(panel(page).getByText("Nobody is named on this sale.", { exact: false })).toBeVisible();
  for (const width of [390, 768, 1280]) { await page.setViewportSize({ width, height: 900 }); await noSideScroll(page); }
  await go(page, "frontdesk", receipt);
  // This receipt isn't open to the front desk today either, and its papers don't show another way in.
  await expect(page.getByText("This receipt isn’t from today, or it was removed.", { exact: false })).toBeVisible();
  await expect(papers).toHaveCount(0);
});

test("a refund from before the company details gets its credit note when asked, and the front desk can't make one", async ({ page }) => {
  // The front desk opens only customers with a visit today, so this is one of them.
  await page.goto(open("/admin/papers/nicha"));
  await page.getByRole("button", { name: "Give back ฿500" }).click();
  await expect(page.locator("[data-kind=refund]")).toBeVisible();
  await expect(page.locator("[data-kind=creditNote]")).toHaveCount(0);
  await realCompany(page, true);
  await go(page, "frontdesk", "/admin/papers/nicha");
  await page.locator("[data-kind=refund]").click();
  await expect(panel(page).getByText("Ask someone who can refund.", { exact: false })).toBeVisible();
  await go(page, "owner", "/admin/papers/nicha");
  await page.locator("[data-kind=refund]").click();
  await panel(page).getByRole("button", { name: "Make a credit note" }).click();
  await expect(panel(page).getByLabel("Why was the money given back?")).toHaveValue("Cut short");
  await panel(page).getByRole("button", { name: "Make credit note" }).click();
  await expect(paper(page)).toContainText("Cut short");
  await expect(paper(page)).toContainText("ใบลดหนี้");
});

test("an open bill gets one invoice, sent as a link that hides what it is for until the customer taps", async ({ page, context }) => {
  await context.grantPermissions(["clipboard-read", "clipboard-write"]);
  await realCompany(page);
  await go(page, "owner", "/admin/papers/tom");
  await page.getByRole("button", { name: "Make invoice" }).click();
  await page.getByLabel("Name").fill("Tom Becker");
  await page.getByLabel("Address").fill("5 Sample Lane, Berlin");
  await page.getByRole("button", { name: "Make invoice" }).click();
  await expect(paper(page)).toContainText("INV2026-00000-000001");
  await expect(paper(page)).toContainText("30 Dec 2026");
  // An address is on file, so one button sends there and the other ways sit beside it.
  await expect(panel(page).getByRole("button", { name: "Send", exact: true })).toHaveCount(0);
  await panel(page).getByRole("button", { name: "Other ways to send" }).click();
  await page.getByRole("menuitem", { name: /WhatsApp/ }).click();
  await expect(page.getByTestId("paper-message")).toContainText("฿2,800.00 to pay by 30 Dec 2026");
  await expect(page.getByTestId("paper-message")).not.toContainText("airport");
  await panel(page).getByRole("radio", { name: "Copy link" }).click();
  await panel(page).getByRole("button", { name: "Copy link", exact: true }).click();
  await expect(panel(page).getByText("Link copied.")).toBeVisible();
  const link = await page.evaluate(() => navigator.clipboard.readText());
  expect(link).toMatch(/\/receipt\/[\w-]{20,}$/);
  await panel(page).getByRole("button", { name: "Back" }).click();
  await panel(page).getByRole("button", { name: "Show a code" }).click();
  await expect(page.getByRole("img", { name: "Code that opens this paper on a phone" })).toBeVisible();

  await page.setViewportSize({ width: 390, height: 844 });
  await go(page, "owner", `/admin/papers/guest?token=${link.split("/").pop()}`);
  await expect(page.getByTestId("guest-receipt-status")).toContainText("To pay: ฿2,800");
  await expect(page.getByText("airport", { exact: false })).toHaveCount(0);
  await page.getByRole("button", { name: "Show the details" }).click();
  await expect(paper(page)).toContainText("Late checkout and airport car");
  await noSideScroll(page);

  // Stopped, the link opens nothing; that it was made stays on record.
  await go(page, "owner", "/admin/papers/tom");
  await page.locator("[data-kind=invoice]").click();
  await panel(page).locator("summary").filter({ hasText: "History" }).click();
  await expect(panel(page).getByRole("button", { name: "Stop this link" })).toHaveCount(2);
  await panel(page).locator("li").filter({ hasText: "Link copied" }).getByRole("button", { name: "Stop this link" }).click();
  await expect(panel(page).locator("li").filter({ hasText: "Link stopped" })).toBeVisible();
  await noSideScroll(page);
  await go(page, "owner", `/admin/papers/guest?token=${link.split("/").pop()}`);
  await expect(page.getByTestId("guest-receipt-unavailable")).toBeVisible();
});

test("a receipt prints on the roll at its own length, and with the tax switch off nothing offers a tax paper", async ({ page }) => {
  const prints = await catchPrints(page);
  await page.goto(open("/admin/customers/settings?tab=receipts", "switches=on"));
  await page.getByRole("radio", { name: "80 mm" }).click();
  await page.getByRole("button", { name: "Save", exact: true }).click();
  await expect(page.getByTestId("toast").filter({ hasText: "Receipt settings saved." })).toBeVisible();
  await expect(page.getByText("Next numbers")).toHaveCount(0);
  await expect(page.getByText(/invoice/i).filter({ hasNotText: "Not a tax invoice" })).toHaveCount(0);
  await go(page, "owner", "/admin/papers/lin");
  await page.locator("[data-kind=receipt]").first().click();
  await expect(paper(page)).toHaveAttribute("data-paper", "80");
  await expect(panel(page).getByRole("button", { name: /tax invoice/i })).toHaveCount(0);
  await expect(panel(page).getByRole("button", { name: "Send", exact: true })).toHaveCount(0);
  await panel(page).getByRole("button", { name: "Print", exact: true }).click();
  await expect.poll(async () => (await prints()).length).toBe(1);
  expect((await prints())[0].css).toMatch(/size: 80mm \d{2,3}mm/);
});

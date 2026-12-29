import { expect, test, type Page } from "@playwright/test";

/*
 * The Money tab of a customer: what is to pay, every transaction with its paper, and the two-tap answers a desk
 * needs. Invented data on the fixture database, on a phone, a tablet and a computer.
 */
type Fixture = { visitFixture: { as(person: string, href: string): void; customers: Record<string, string>; fillSellerTaxId(): Promise<void> } };

const open = (path: string, more = "&switches=all") => `/tests/browser/customer-visit.html?path=${encodeURIComponent(path)}${more}`;
const ready = (page: Page) => expect(page.getByRole("heading", { name: "Transactions" })).toBeVisible({ timeout: 30_000 });
const rows = (page: Page) => page.getByTestId("money-row");
/** The row opens its paper (or what is in it), with everything that can be done with it. */
const openRow = async (page: Page, words: string) => {
  await rows(page).filter({ hasText: words }).first().getByRole("button").click();
  return page.getByRole("dialog");
};
const sideways = (page: Page) => page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
const shot = (page: Page, name: string) => process.env.MONEY_SHOTS ? page.screenshot({ path: `${process.env.MONEY_SHOTS}/${name}-${page.viewportSize()!.width}.png` }) : undefined;

/** A blank page stands in for the email or chat app the message opens. */
const noApps = (page: Page) => page.addInitScript(() => { window.open = () => null; });

for (const width of [390, 768, 1280]) {
  test.describe(`${width}px`, () => {
    test.use({ viewport: { width, height: 844 } });

    test("sends last week's receipt in one tap, to the address it names first", async ({ page }) => {
      await noApps(page);
      await page.goto(open("/admin/customers/nicha?tab=money"));
      await ready(page);
      expect(await sideways(page)).toBeLessThanOrEqual(0);
      await shot(page, "list");
      const details = await openRow(page, "R-000011");
      const send = details.getByRole("button", { name: "Send Receipt R-000011 to email nicha@example.com" });
      await shot(page, "details");
      await send.click();
      await expect(page.getByRole("status").filter({ hasText: "Message ready." })).toBeVisible();
    });

    test("takes a balance in the real Checkout and comes back", async ({ page }) => {
      await page.goto(open("/admin/customers/james?tab=money"));
      await ready(page);
      const due = page.getByTestId("to-pay-row");
      await expect(due).toContainText("29,400");
      await shot(page, "to-pay");
      await due.getByRole("button", { name: "Take payment" }).click();
      const back = page.getByRole("link", { name: /^Back to / });
      await expect(back).toBeVisible({ timeout: 20_000 });
      await expect(page.getByText("29,400").first()).toBeVisible();
      await shot(page, "checkout");
      await back.click();
      await ready(page);
      // The debt is still there, now as the bill that holds it.
      const bill = page.getByTestId("to-pay-bill");
      await expect(bill).toContainText("29,400");
      await expect(bill).toContainText("Open bill");
      await shot(page, "after-back");
      await bill.getByRole("button", { name: "Take payment" }).click();
      await expect(back).toBeVisible({ timeout: 20_000 });
      await page.goBack();
      await ready(page);
      await expect(bill).toContainText("29,400");
    });

    test("searches, filters, sorts and opens a paper that Back closes", async ({ page }) => {
      await page.goto(open("/admin/customers/nicha?tab=money"));
      await ready(page);
      const search = page.getByRole("searchbox", { name: "Search transactions" });
      await search.fill("R-000009");
      await expect(rows(page).filter({ hasText: "R-000009" }).first()).toBeVisible();
      await expect(rows(page).filter({ hasText: "R-000011" })).toHaveCount(0);
      await search.fill("nothing like this");
      await expect(page.getByText("Nothing matches.")).toBeVisible();
      await search.fill("");
      await page.getByRole("tab", { name: "Stays" }).or(page.getByRole("button", { name: "Stays", exact: true })).click();
      await expect(rows(page)).toHaveCount(1);
      await page.getByRole("tab", { name: "All" }).or(page.getByRole("button", { name: "All", exact: true })).click();
      await page.getByRole("combobox", { name: "Sort by" }).click();
      await page.getByRole("option", { name: /Amount/ }).click();
      await expect(rows(page).first()).toContainText("38,000");

      const paper = await openRow(page, "R-000011");
      await expect(paper).toContainText("R-000011");
      expect(page.url()).toContain("doc%3D");
      await shot(page, "paper");
      await page.goBack();
      await expect(paper).toBeHidden();
      await ready(page);
    });

    test("offers the receipt of a refund once, beside what was refunded", async ({ page }) => {
      await page.goto(open("/admin/customers/nicha?tab=money"));
      await ready(page);
      const paper = await openRow(page, "R-000011");
      await paper.getByRole("button", { name: "Refund Receipt R-000011" }).click();
      const refund = page.getByRole("dialog", { name: "Record refund" });
      await refund.getByLabel(/Refund amount/).fill("500");
      await refund.getByRole("button", { name: "Not happy" }).click();
      await refund.getByRole("button", { name: /^Record refund/ }).click();
      await expect(refund).toBeHidden();
      await expect(paper.getByRole("button", { name: "Open refund receipt" })).toHaveCount(1);
      // "Refund" at the top stays the button that gives money back.
      await expect(paper.getByRole("button", { name: /^Refund receipt R-/i })).toHaveCount(1);
      await expect(paper.getByRole("button", { name: /^Refund receipt R-/i })).toHaveAccessibleName(/left$/);
    });

    test("makes a tax invoice for a company, refunds part and writes the credit note", async ({ page }) => {
      await page.goto(open("/admin/customers/nicha?tab=money"));
      await ready(page);
      await page.evaluate(() => (window as unknown as Fixture).visitFixture.fillSellerTaxId());
      const paper = await openRow(page, "R-000011");
      await paper.getByRole("button", { name: "Make a tax invoice" }).click();
      await paper.getByRole("button", { name: /company/i }).first().click();
      await paper.getByLabel("Company name").fill("Invented Trading Co");
      await paper.getByLabel(/Tax ID/).fill("0105561000003");
      await paper.getByLabel(/Address/).fill("1 Invented Road, Bangkok 10110");
      await shot(page, "company");
      await paper.getByRole("button", { name: "Save company" }).click();
      await paper.getByRole("button", { name: "Make tax invoice" }).click();
      await expect(paper).toContainText(/TI|Tax invoice/);
      await shot(page, "tax-invoice");
      await page.goBack();

      await expect(paper).toBeHidden();

      // Its row now names the tax invoice, and the receipt's number still finds it.
      const invoiced = rows(page).filter({ hasText: "Tax invoice" }).first();
      await page.getByRole("searchbox", { name: "Search transactions" }).fill("R-000011");
      await expect(rows(page)).toHaveCount(1);
      await page.getByRole("searchbox", { name: "Search transactions" }).fill("");
      await invoiced.getByRole("button").click();
      await paper.getByRole("button", { name: "Refund Receipt R-000011" }).click();
      const refund = page.getByRole("dialog", { name: "Record refund" });
      await shot(page, "refund");
      await refund.getByLabel(/Refund amount/).fill("500");
      // What is given back and what stays; never "No change" beside a price.
      await expect(refund).toContainText("Goes back ฿500");
      await expect(refund).not.toContainText("No change");
      await refund.getByRole("button", { name: "Not happy" }).click();
      await refund.getByRole("button", { name: /^Record refund/ }).click();
      await expect(refund).toBeHidden();
      await expect(invoiced).toContainText("฿500 refunded");
      await expect(invoiced).toContainText("Paid ฿1,000");
      // The tax invoice's refund has its credit note at once, in the same row's details.
      await paper.getByRole("button", { name: /^Credit note CN/ }).click();
      await expect(paper).toContainText("Not happy");
      await shot(page, "credit-note");
      await page.goBack();
      await page.goBack();
      await expect(paper).toBeHidden();
      await shot(page, "after-credit");
    });
  });
}

test.describe("a phone", () => {
  // A real phone's pointer: the app's components grow to their touch sizes.
  test.use({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true });
  test("on a phone every tap target of the tab, its rows' details and the refund form is 44px", async ({ page }) => {
    await page.goto(open("/admin/customers/nicha?tab=money"));
    await ready(page);
    /** What is smaller than 44px under `inside`, by the area that takes the tap. */
    const small = (inside: string) => page.locator(inside).last().evaluate((root) => [...root.querySelectorAll<HTMLElement>("button, a[href], input, select, textarea, [role=combobox], [role=tab], label:has(input[type=checkbox])")]
      .flatMap((element) => {
        if (element.matches("input[type=checkbox]") && element.closest("label")) return [];
        const box = element.getBoundingClientRect();
        return box.width > 1 && box.height > 1 && (box.width < 44 || box.height < 44) ? [`${element.getAttribute("aria-label") ?? element.textContent?.trim()} ${Math.round(box.width)}x${Math.round(box.height)}`] : [];
      }));
    expect(await small("section[aria-labelledby=money-history]")).toEqual([]);
    await openRow(page, "R-000011");
    await expect(page.getByRole("list", { name: "What is in this row" })).toBeVisible();
    expect(await small("[role=dialog]")).toEqual([]);
    await page.getByRole("dialog").getByRole("button", { name: /^Refund/ }).click();
    await expect(page.getByRole("dialog", { name: "Record refund" })).toBeVisible();
    expect(await small("[role=dialog]")).toEqual([]);
  });
});

test("old addresses land on the Money tab, on the right part", async ({ page }) => {
  for (const [path, heading] of [["?tab=transactions", "Transactions"], ["?tab=balances", "Balances"], ["#packages", "Balances"]]) {
    const [query, hash] = path.split("#");
    await page.goto(`${open(`/admin/customers/nicha${query}`)}${hash ? `#${hash}` : ""}`);
    await ready(page);
    await expect(page.getByRole("heading", { name: heading })).toBeInViewport();
  }
});

test("companies sit with the balances, and are added and changed there", async ({ page }) => {
  await page.goto(open("/admin/customers/tom?tab=money"));
  await ready(page);
  await page.getByRole("button", { name: "Add a company" }).click();
  const form = page.getByRole("dialog");
  await form.getByLabel(/Tax ID/).fill("0105561000003");
  await form.getByLabel("Company name").fill("Invented Trading Co");
  await form.getByLabel("Address").fill("1 Invented Road, Bangkok 10110");
  await form.getByRole("button", { name: "Save company" }).click();
  await expect(form).toBeHidden();
  await page.getByRole("button", { name: "Edit Invented Trading Co" }).click();
  await expect(form.getByLabel("Company name")).toHaveValue("Invented Trading Co");
  await page.keyboard.press("Escape");
  await expect(form).toBeHidden();
});

test("tax papers off: no tax button or word, and sending says what to do instead", async ({ page }) => {
  await page.goto(open("/admin/customers/tom?tab=money", "&switches=on"));
  await ready(page);
  await expect(page.getByRole("button", { name: /invoice/i })).toHaveCount(0);
  await expect(page.locator("body")).not.toContainText(/tax|VAT|credit note/i);
  await expect(page.getByRole("heading", { name: "Companies" })).toHaveCount(0);
  await openRow(page, "R-0000");
  await expect(page.getByRole("dialog").getByRole("button", { name: /^Print/ })).toBeVisible();
  await expect(page.getByRole("dialog")).toContainText("Not a tax invoice");
  await expect(page.getByRole("dialog").getByRole("button", { name: /tax invoice/i })).toHaveCount(0);
});

test("without money nothing of the tab is shown, and refund is its own switch", async ({ page }) => {
  await page.goto(open("/admin/customers/nicha?tab=money", "&switches=all&as=therapist&shell=off"));
  // No Money tab for them: the address of one opens the visit.
  const tabs = page.getByRole("navigation", { name: "Customer page" });
  await expect(tabs.getByRole("link", { name: "Visit" })).toHaveAttribute("aria-current", "page", { timeout: 30_000 });
  await expect(tabs.getByRole("link", { name: "Money" })).toHaveCount(0);
  await expect(rows(page)).toHaveCount(0);
  await expect(page.locator("body")).not.toContainText("R-000011");
  await page.evaluate(() => {
    const fixture = (window as unknown as Fixture).visitFixture;
    fixture.as("frontdesk", `/admin/customers/${fixture.customers.nicha}?tab=money`);
  });
  await ready(page);
  await rows(page).first().getByRole("button").click();
  await expect(page.getByRole("dialog")).toBeVisible();
  await expect(page.getByRole("button", { name: /^Refund/ })).toHaveCount(0);
});

test("a receipt prints alone", async ({ page }) => {
  await page.goto(open("/admin/customers/nicha?tab=money"));
  await ready(page);
  await openRow(page, "R-000011");
  await expect(page.getByRole("dialog").getByRole("button", { name: /Print/ }).first()).toBeVisible();
  await page.emulateMedia({ media: "print" });
  await expect(page.getByRole("heading", { name: "Transactions" })).toBeHidden();
  await shot(page, "print");
});

test("an open bill gets an invoice to pay later, and a stay's refund uses the booking's own form", async ({ page }) => {
  await page.goto(open("/admin/customers/tom?tab=money"));
  await ready(page);
  await page.evaluate(() => (window as unknown as Fixture).visitFixture.fillSellerTaxId());
  await expect(page.getByTestId("unpaid-total")).toHaveText("฿2,800");
  await page.getByRole("button", { name: "Pay later: make invoice" }).click();
  const form = page.getByRole("dialog");
  await form.getByLabel(/Address/).fill("1 Invented Road, Bangkok 10110");
  await form.getByRole("button", { name: "Make invoice" }).click();
  await expect(page.getByRole("dialog", { name: /Invoice/ })).toBeVisible();
  await page.goBack();
  await expect(page.getByTestId("to-pay-bill").getByRole("button", { name: "Open invoice" })).toBeVisible();

  await page.evaluate(() => {
    const fixture = (window as unknown as Fixture).visitFixture;
    fixture.as("owner", `/admin/customers/${fixture.customers.james}?tab=money`);
  });
  await ready(page);
  await page.getByRole("searchbox", { name: "Search transactions" }).fill("Stay at");
  await rows(page).filter({ hasText: "Stay at" }).first().getByRole("button").click();
  await page.getByRole("dialog").getByRole("button", { name: /^Refund/ }).click();
  await expect(page.getByRole("dialog")).toContainText("only gives back money paid above its price");
  await expect(page.getByRole("dialog").getByRole("link", { name: "Open booking" })).toBeVisible();
});

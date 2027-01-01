import { expect, test, type Page } from "@playwright/test";

/* Today's list, linking, contact and "Book next", in the fixture with the app's real functions and invented people. */
const open = (query: string) => `/tests/browser/customer-visit.html?switches=on&${query}`;
const LIST = "path=/admin/customers?scope=today";

function watch(page: Page) {
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(error.message));
  page.on("console", (message) => { if (message.type() === "error") errors.push(message.text()); });
  return errors;
}
const fits = async (page: Page) => expect(await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)).toBeLessThanOrEqual(0);
const shot = (page: Page, name: string) => page.screenshot({ path: `test-results/visit-list/${name}.png` });

for (const width of [390, 768, 1280]) {
  test.describe(`at ${width} px`, () => {
    test.use({ viewport: { width, height: 850 }, hasTouch: width < 1000 });

    test("a therapist finds their next customer, searches, filters and sorts", async ({ page }) => {
      const errors = watch(page);
      await page.goto(open(`as=therapist&${LIST}`));
      const here = page.getByRole("region", { name: "Here, waiting" });
      await expect(here.getByRole("link", { name: /Nicha Sutham/ })).toBeVisible({ timeout: 30_000 });
      await expect(page.getByRole("link", { name: /Next for you: Nicha Sutham/ })).toBeVisible();
      await fits(page);
      await shot(page, `list-${width}`);
      await page.getByRole("searchbox", { name: "Search today" }).fill("anna");
      await expect(here).toHaveCount(0);
      await expect(page.getByRole("link", { name: /Anna Keller/ }).first()).toBeVisible();
      await page.getByRole("searchbox", { name: "Search today" }).fill("nobody at all");
      await page.getByRole("button", { name: "Show all of today" }).click();
      await page.getByRole("tab", { name: "My turn" }).click();
      await expect(page.getByRole("link", { name: /Nicha Sutham/ }).first()).toBeVisible();
      await expect(page.getByRole("link", { name: /Somchai/ })).toHaveCount(0);
      await page.getByRole("tab", { name: "Everyone" }).click();
      await page.getByRole("button", { name: /Filter and sort/ }).click();
      await page.getByRole("combobox", { name: "Sort by" }).click();
      await page.getByRole("option", { name: "Name" }).click();
      await page.getByRole("combobox", { name: "Kind of visit" }).click();
      await page.getByRole("option").nth(1).click();
      await expect(page.getByRole("button", { name: "Filter and sort (on)" })).toBeVisible();
      await fits(page);
      await page.getByRole("button", { name: "Clear" }).click();
      // One tap to the next customer.
      await page.getByRole("link", { name: /Next for you/ }).click();
      await expect(page.getByRole("heading", { name: "Nicha Sutham", level: 1 })).toBeVisible();
      // On a wide screen the list stays beside the customer.
      const beside = page.getByRole("complementary", { name: "Today’s visits" });
      if (width >= 1280) await expect(beside.getByRole("link", { name: /Anna Keller/ }).first()).toBeVisible();
      else await expect(beside).toHaveCount(0);
      await fits(page);
      await shot(page, `customer-${width}`);
      expect(errors).toEqual([]);
    });

    test("the front desk links the walk-in by phone number", async ({ page }) => {
      const errors = watch(page);
      await page.goto(open(`as=frontdesk&${LIST}`));
      await page.getByRole("button", { name: /^Link customer to/ }).first().click({ timeout: 30_000 });
      const dialog = page.getByRole("dialog", { name: "Link customer" });
      const everyone = await dialog.getByRole("button", { name: "Find and link" }).count() === 0;
      if (everyone) {
        await dialog.getByLabel("Name, phone or email").fill("Lin");
        await dialog.getByRole("button", { name: "Link Lin Zhao" }).click();
      } else {
        await dialog.getByLabel("Whole phone number or email").fill("+66 81 000 0000");
        await dialog.getByRole("button", { name: "Find and link" }).click();
        await expect(dialog.getByRole("alert")).toHaveText("No customer found with that phone or email.");
        await dialog.getByLabel("Whole phone number or email").fill("+66 81 000 2286");
        await dialog.getByRole("button", { name: "Find and link" }).click();
      }
      await expect(page.getByRole("link", { name: /Lin Zhao/ })).toBeVisible();
      await fits(page);
      expect(errors).toEqual([]);
    });

    test("the front desk calls, books in a month with the same therapist, moves and cancels", async ({ page }) => {
      // Opens the whole page twice: on a busy machine one of them can take half of the usual time.
      test.slow();
      const errors = watch(page);
      await page.goto(open("as=frontdesk&path=/admin/visit-panel?who=Nicha"));
      await expect(page.getByRole("link", { name: "Call, ending 4821" })).toBeVisible({ timeout: 30_000 });
      await shot(page, `contact-${width}`);
      await page.getByRole("button", { name: "Edit phone or email" }).click();
      await page.getByLabel("Email").fill("nicha.new@example.com");
      await page.getByRole("button", { name: "Save" }).click();
      await expect(page.getByRole("link", { name: "nicha.new@example.com" })).toBeVisible();

      await page.goto(open("as=frontdesk&path=/admin/visit-panel?who=Nicha%26panel=book"));
      // One month is chosen already: the next tap books.
      await expect(page.getByRole("button", { name: "1 month" })).toHaveAttribute("aria-pressed", "true", { timeout: 30_000 });
      const times = page.getByRole("list", { name: "Free times" }).getByRole("button");
      await expect(times.first()).toContainText("Mali");
      await fits(page);
      await shot(page, `book-${width}`);
      await times.first().click();
      await expect(page.getByRole("status").filter({ hasText: /^Booked .* with Mali\./ })).toBeVisible();
      const coming = page.getByRole("region", { name: "Coming bookings" });
      await expect(coming.getByRole("listitem")).toHaveCount(1);
      await coming.getByRole("button", { name: "Move" }).click();
      await times.nth(2).click();
      await expect(page.getByRole("status").filter({ hasText: /^Moved to / })).toBeVisible();
      await coming.getByRole("button", { name: "Cancel booking" }).click();
      await coming.getByRole("button", { name: "Yes, cancel it" }).click();
      await expect(coming).toHaveCount(0);
      expect(errors).toEqual([]);
    });
  });
}

type Fixture = { customers: Record<string, string>; extra(method: string, ...args: unknown[]): Promise<unknown> };
const extra = (page: Page, method: string, ...args: unknown[]) => page.evaluate(
  ([name, rest]) => (window as unknown as { visitFixture: Fixture }).visitFixture.extra(name as string, ...rest as unknown[]), [method, args] as const);
const listReady = async (page: Page, person: string) => {
  await page.goto(open(`as=${person}&${LIST}`));
  await expect(page.getByRole("region", { name: "Here, waiting" })).toBeVisible({ timeout: 30_000 });
};

for (const width of [390, 1280]) {
  test.describe(`the refusals and limits at ${width} px`, () => {
    test.use({ viewport: { width, height: 850 }, hasTouch: width < 1000 });

    test("a new customer with a phone already on file is not added twice", async ({ page }) => {
      const errors = watch(page);
      await listReady(page, "frontdesk");
      await page.getByRole("button", { name: "New customer" }).click();
      const dialog = page.getByRole("dialog", { name: "New customer" });
      await dialog.getByLabel("Name").fill("Someone Else");
      await dialog.getByLabel("Phone").fill("+66 81 000 2286");
      await dialog.getByRole("button", { name: "Add customer" }).click();
      await expect(dialog.getByRole("alert")).toContainText("Someone with this phone or email is already a customer.");
      await expect(dialog.getByRole("button", { name: /anyway|^Use / })).toHaveCount(0);
      await expect(dialog).not.toContainText("Lin Zhao");
      await fits(page);
      await shot(page, `new-same-${width}`);
      expect(errors).toEqual([]);
    });

    test("an agreement or a link is stopped with one answer for anyone", async ({ page }) => {
      const errors = watch(page);
      await listReady(page, "nurse");
      await page.getByRole("button", { name: "Withdraw consent or stop a link" }).click();
      const dialog = page.getByRole("dialog", { name: "Withdraw consent or stop a link" });
      for (const match of ["+66 81 000 2286", "+66 89 999 9999"]) {
        await dialog.getByLabel("Whole phone number or email").fill(match);
        await dialog.getByRole("button", { name: "Confirm" }).click();
        await expect(dialog.getByRole("status")).toHaveText("If this person has shared results or an agreement, it is stopped now.");
      }
      await expect(dialog).not.toContainText("Lin Zhao");
      await fits(page);
      await shot(page, `stop-${width}`);
      expect(errors).toEqual([]);
    });

    test("linking after the start says there is a doctor's rule", async ({ page }) => {
      const errors = watch(page);
      await listReady(page, "frontdesk");
      const lin = await page.evaluate(() => (window as unknown as { visitFixture: Fixture }).visitFixture.customers.lin);
      await extra(page, "addHistory", lin);
      const guest = await extra(page, "beginWalkIn") as string;
      await page.getByRole("button", { name: new RegExp(`^Link customer to ${guest}`) }).click();
      const dialog = page.getByRole("dialog", { name: "Link customer" });
      await dialog.getByLabel("Whole phone number or email").fill("+66 81 000 2286");
      await dialog.getByRole("button", { name: "Find and link" }).click();
      const rule = page.getByRole("alertdialog");
      await expect(rule).toContainText("This customer has a doctor’s rule. Tell the therapist to look at the visit page.");
      await fits(page);
      await shot(page, `rule-${width}`);
      expect(errors).toEqual([]);
    });

    test("visits past the first 200 are counted and can be shown", async ({ page }) => {
      const errors = watch(page);
      await listReady(page, "frontdesk");
      await extra(page, "addManyVisits", 205);
      const count = page.getByRole("status").filter({ hasText: /visits$/ });
      await expect(count).toContainText("+ visits", { timeout: 30_000 });
      await page.getByRole("button", { name: "Show more visits" }).click();
      await expect(count).not.toContainText("+", { timeout: 30_000 });
      await expect(page.getByRole("button", { name: "Show more visits" })).toHaveCount(0);
      await fits(page);
      expect(errors).toEqual([]);
    });

    test("an online stay nobody paid shows the typed name only", async ({ page }) => {
      const errors = watch(page);
      await listReady(page, "frontdesk");
      await extra(page, "addUnpaidStay");
      const row = page.getByRole("listitem").filter({ hasText: "Online Guest" });
      await expect(row).toContainText("Online booking, not paid yet");
      await expect(page.getByText("Malee Real")).toHaveCount(0);
      await expect(row.getByRole("button", { name: /^Link customer/ })).toHaveCount(0);
      await row.scrollIntoViewIfNeeded();
      await fits(page);
      await shot(page, `unpaid-${width}`);
      expect(errors).toEqual([]);
    });

    test("a visit is booked again with its service and therapist", async ({ page }) => {
      const errors = watch(page);
      await page.goto(open("as=frontdesk&path=/admin/visit-panel?who=Nicha%26panel=again"));
      await page.getByRole("button", { name: "Book again" }).click({ timeout: 30_000 });
      const times = page.getByRole("list", { name: "Free times" }).getByRole("button");
      await expect(times.first()).toContainText("Mali", { timeout: 30_000 });
      await fits(page);
      await shot(page, `again-${width}`);
      // The front desk has no calendar: this window does it all, and names nothing they can't open.
      await expect(page.getByRole("link", { name: /on the calendar/ })).toHaveCount(0);
      await times.first().click();
      await expect(page.getByRole("status").filter({ hasText: /^Booked .* with Mali\./ })).toBeVisible();
      expect(errors).toEqual([]);
    });
  });
}

test("who has the calendar too takes the customer there, for several people or the waiting list: the bar there has them in it", async ({ page }) => {
  const errors = watch(page);
  await page.goto(open("as=owner&path=/admin/visit-panel?who=Nicha%26panel=again"));
  await page.getByRole("button", { name: "Book again" }).click({ timeout: 30_000 });
  await page.getByRole("link", { name: "Several people or the waiting list: on the calendar" }).click();
  await expect(page.getByTestId("in-hand")).toContainText("Nicha Sutham", { timeout: 30_000 });
  await expect(page.getByTestId("in-hand-main")).toContainText(/\d\d:\d\d with/);
  expect(errors).toEqual([]);
});

test("the list and a booking work from the keyboard", async ({ page }) => {
  await page.goto(open(`as=therapist&${LIST}`));
  await expect(page.getByRole("link", { name: /Next for you/ })).toBeVisible({ timeout: 30_000 });
  await page.getByRole("link", { name: /Next for you/ }).focus();
  await page.keyboard.press("Enter");
  await expect(page.getByRole("heading", { name: "Nicha Sutham", level: 1 })).toBeVisible();
  await page.goto(open("as=frontdesk&path=/admin/visit-panel?who=Nicha%26panel=book"));
  const first = page.getByRole("list", { name: "Free times" }).getByRole("button").first();
  await expect(first).toBeVisible({ timeout: 30_000 });
  await first.focus();
  await page.keyboard.press("Enter");
  await expect(page.getByRole("button", { name: "Undo" })).toBeVisible();
  await page.getByRole("button", { name: "Undo" }).focus();
  await page.keyboard.press("Enter");
  await expect(page.getByRole("status").filter({ hasText: "Booking undone." })).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(page.getByText("Closed")).toBeVisible();
});

test("people without the list, and the switch off, keep today's directory", async ({ page }) => {
  await page.goto("/tests/browser/customer-visit.html?switches=off&as=owner&path=/admin/customers");
  await expect(page.getByRole("region", { name: "Customers" })).toBeVisible({ timeout: 30_000 });
  await expect(page.getByRole("navigation", { name: "Customers" })).toHaveCount(0);
});

import { expect, test, type Page } from "@playwright/test";

/*
 * Settings › Permissions and what a person's own list opens, on the customer visit fixture: the real admin shell on
 * the app's own Convex functions, tapped like a tablet or phone.
 */
const SIZES = { phone: { width: 390, height: 844 }, ipad: { width: 768, height: 1024 }, desktop: { width: 1280, height: 800 } } as const;
test.use({ hasTouch: true });

const PERMISSIONS = "/admin/customers/settings?tab=permissions";
async function open(page: Page, path: string, { as = "owner", switches = "on" } = {}) {
  await page.goto(`/tests/browser/customer-visit.html?path=${encodeURIComponent(path)}&as=${as}&switches=${switches}`);
  await page.locator(`[data-signed-in=${as}]`).waitFor({ state: "attached" });
}
const as = (page: Page, person: string, href: string) => page.evaluate(([who, to]) =>
  (window as unknown as { visitFixture: { as(person: string, href: string): void } }).visitFixture.as(who, to), [person, href] as const);
const at = (page: Page) => page.evaluate(() => document.body.dataset.navigation ?? "");

/** Nothing scrolls sideways, and every control in `scope` is at least 44px for a finger. */
async function fits(page: Page, scope = "main") {
  expect(await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth)).toBeLessThanOrEqual(0);
  const small = await page.locator(scope).evaluateAll((roots) => roots.flatMap((root) => [...root.querySelectorAll<HTMLElement>("button, a[href], [role=switch], [role=checkbox], label:has(input[type=checkbox])")]
    .filter((node) => !node.closest("[data-slot=dialog-close]") && node.getClientRects().length > 0 && !node.closest("[hidden]"))
    .map((node) => ({ text: (node.getAttribute("aria-label") ?? node.textContent ?? "").trim().slice(0, 40), ...(({ width, height }) => ({ width: Math.round(width), height: Math.round(height) }))(node.getBoundingClientRect()) }))
    .filter(({ width, height }) => height < 44 || width < 40)));
  expect(small).toEqual([]);
}

test.describe("on a phone", () => {
  test.use({ viewport: SIZES.phone, isMobile: true });

  test("a list of people; a name opens their own switches, saved at once, with Undo", async ({ page }) => {
    await open(page, PERMISSIONS);
    const people = page.getByRole("list", { name: "People", exact: true });
    await expect(people.getByRole("button", { name: /Ploy/ })).toContainText("8 of 15");
    await expect(people.getByRole("button", { name: /Beam/ })).toContainText("Today’s rules");
    await expect(page.getByRole("table")).toHaveCount(0);
    await fits(page);
    await page.screenshot({ path: test.info().outputPath("people.png") });

    await people.getByRole("button", { name: /Ploy/ }).tap();
    const panel = page.getByRole("dialog", { name: "Ploy" });
    const photos = panel.getByRole("switch", { name: "Take photos" });
    await expect(photos).toBeChecked();
    await photos.tap();
    await expect(photos).not.toBeChecked();
    await expect(panel.getByRole("status").getByText("Ploy: “Take photos” is off.")).toBeVisible();
    await expect(panel).toContainText("7 of 15");
    await fits(page, "[data-testid=person-panel]");
    await page.screenshot({ path: test.info().outputPath("person.png") });
    await panel.getByRole("button", { name: "Undo" }).tap();
    await expect(photos).toBeChecked();
    await expect(panel).toContainText("8 of 15");
  });

  test("the Visit team lands on today's customers, with no Checkout and no money", async ({ page }) => {
    await open(page, "/admin", { as: "therapist" });
    await expect(page.getByRole("link", { name: /Nicha Sutham/ }).first()).toBeVisible();
    expect(await at(page)).toBe("/admin/customers");
    await expect(page.getByText("Today’s customers")).toBeVisible();
    await expect(page.getByRole("link", { name: "Checkout" })).toHaveCount(0);
    await expect(page.getByText("฿")).toHaveCount(0);
    await expect(page.getByRole("button", { name: "New customer" })).toHaveCount(0);
    await fits(page, "main header, main nav");
    await page.screenshot({ path: test.info().outputPath("visit-team.png") });
    // Every address of the desk sends them back to their list.
    for (const path of ["/admin/checkout", "/admin/today", "/admin/staff/calendar", "/admin/customers/tags", "/admin/settings"]) {
      await as(page, "therapist", path);
      await expect.poll(() => at(page), path).toBe("/admin/customers");
    }
  });
});

test.describe("on an iPad", () => {
  test.use({ viewport: SIZES.ipad });

  test("the table shows as many people as fit, and the rest behind Next", async ({ page }) => {
    await open(page, PERMISSIONS);
    const table = page.getByRole("table");
    await expect(table.getByRole("columnheader", { name: "You" })).toBeVisible();
    await expect(page.getByText(/^People 1–\d of 6$/)).toBeVisible();
    await fits(page);
    await page.screenshot({ path: test.info().outputPath("table.png"), fullPage: true });
    // People with their own list come first; those on today's rules are behind Next.
    const box = table.getByRole("checkbox", { name: "Ploy: Take photos" });
    await expect(box).toHaveAttribute("aria-checked", "true");
    await box.tap();
    await expect(box).toHaveAttribute("aria-checked", "false");
    await expect(page.getByText("Ploy: “Take photos” is off.")).toBeVisible();
    await page.getByRole("navigation", { name: "People across" }).getByRole("button", { name: "Next" }).tap();
    await expect(table.getByRole("columnheader", { name: /Beam/ })).toBeVisible();
    await expect(table.getByRole("columnheader", { name: "You" })).toBeVisible();
  });

  test("see the page as someone: marked, only for looking, the server's answer", async ({ page }) => {
    await open(page, PERMISSIONS);
    await page.getByRole("columnheader").getByRole("button", { name: /Dr\. Krit/ }).tap();
    await page.getByRole("dialog", { name: "Dr. Krit" }).getByRole("button", { name: "See the page as Dr. Krit" }).tap();
    const seen = page.getByRole("dialog", { name: "The page as Dr. Krit" });
    await expect(seen.getByText(/Only for looking/)).toBeVisible();
    await expect(seen.getByRole("region", { name: "Where they start" })).toContainText("Opens customers with a visit today");
    await expect(seen.getByRole("region", { name: "Today’s customers for them" })).toContainText("Somchai Wattana");
    await expect(seen.getByRole("region", { name: "On a customer’s page" })).toContainText("Balance (not for them)");
    // Their list has health results, but health records are off for the shop.
    await expect(seen.getByRole("region", { name: "On a customer’s page" })).toContainText("Blood test (not for them)");
    // Besides their customers, only ways out: nothing in it changes anything.
    const list = seen.getByRole("region", { name: "Today’s customers for them" });
    expect((await seen.getByRole("button").count()) - (await list.getByRole("button").count())).toBe(2);
    await fits(page, "[data-testid=see-as]");
    await page.screenshot({ path: test.info().outputPath("see-as.png") });
    await seen.getByRole("button", { name: "Stop looking" }).tap();
    await expect(page.getByRole("dialog", { name: "Dr. Krit" })).toBeVisible();
  });

  test("invites someone to the Visit team in one step", async ({ page }) => {
    await open(page, PERMISSIONS);
    await page.getByRole("button", { name: "Invite" }).tap();
    const panel = page.getByRole("dialog", { name: "Invite to the Visit team" });
    // No switch gives Checkout here.
    await expect(panel.getByRole("switch", { name: /See money/ })).toHaveCount(0);
    await panel.getByRole("button", { name: "Invite" }).tap();
    await expect(panel.getByRole("alert")).toHaveText("Enter a valid email.");
    await panel.getByLabel("Email").fill("lena@example.com");
    await panel.getByRole("group", { name: "Copy from" }).getByRole("button", { name: "Fern" }).tap();
    await expect(panel.getByRole("switch", { name: "See and add guest registration" })).toBeChecked();
    await panel.getByRole("checkbox", { name: "Tideglass Pool Residence" }).check();
    await fits(page, "[data-testid=invite-panel]");
    await page.screenshot({ path: test.info().outputPath("invite.png") });
    await panel.getByRole("button", { name: "Invite" }).tap();
    await expect(page.getByText(/Invited lena@example\.com/)).toBeVisible();
    await expect(page.getByRole("columnheader").getByRole("button", { name: /Lena.*Visit team · invited/ })).toBeVisible();
  });
});

test.describe("on a desktop", () => {
  test.use({ viewport: SIZES.desktop });

  test("everyone across; taking Checkout asks first, and someone without a list keeps today's rules", async ({ page }) => {
    await open(page, PERMISSIONS);
    const table = page.getByRole("table");
    await expect(table.getByRole("columnheader")).toHaveCount(8 + 5);
    await fits(page);
    await page.screenshot({ path: test.info().outputPath("table.png"), fullPage: true });
    const money = table.getByRole("checkbox", { name: "Fern: See money, take payments, send receipts" });
    await money.tap();
    const ask = page.getByRole("alertdialog", { name: "Take Checkout from Fern?" }).or(page.getByRole("dialog", { name: "Take Checkout from Fern?" }));
    await ask.getByRole("button", { name: "Keep Checkout" }).tap();
    await expect(money).toHaveAttribute("aria-checked", "true");
    await money.tap();
    await ask.getByRole("button", { name: "Take Checkout" }).tap();
    await expect(money).toHaveAttribute("aria-checked", "false");
    await expect(table.getByRole("checkbox", { name: "Fern: Refund, fix and cancel receipts" })).toBeDisabled();
    // On their own device: no till any more.
    await as(page, "frontdesk", "/admin/checkout");
    await expect.poll(() => at(page)).toBe("/admin/customers");
    await expect(page.getByRole("link", { name: "Checkout" })).toHaveCount(0);

    await as(page, "owner", PERMISSIONS);
    await table.getByRole("columnheader").getByRole("button", { name: /Beam/ }).tap();
    await page.getByRole("dialog", { name: "Beam" }).getByRole("button", { name: "Start their own list" }).tap();
    const panel = page.getByRole("dialog", { name: "Beam" });
    await expect(panel).toContainText("3 of 15");
    for (const name of ["Add bookings and check in", "See money, take payments, send receipts", "Open any customer"]) await expect(panel.getByRole("switch", { name })).toBeChecked();
    // A new list takes nothing away: Checkout is still there.
    await as(page, "cashier", "/admin/checkout");
    await expect(page.getByRole("heading", { name: "Checkout", level: 1 })).toBeVisible();
    await expect(page.getByRole("link", { name: "Checkout" }).first()).toBeVisible();
  });

  test("Team asks before it gives Checkout to someone on the Visit team", async ({ page }) => {
    await open(page, "/admin/settings?tab=team");
    const row = page.getByTestId("team-person").filter({ hasText: "mali@example.com" });
    await expect(row.getByTestId("team-roles")).toHaveText("Visit team");
    await row.getByRole("button", { name: /Change roles/ }).tap();
    await row.getByRole("combobox", { name: /Desk role/ }).tap();
    await page.getByRole("option", { name: "Manager" }).tap();
    const ask = page.getByRole("dialog", { name: /Give Mali Checkout/ }).or(page.getByRole("alertdialog", { name: /Give Mali Checkout/ }));
    await ask.getByRole("button", { name: "Keep without Checkout" }).tap();
    await expect(row).toContainText("Nothing changed. Mali has no Checkout.");
    await expect(row.getByTestId("team-roles")).toHaveText("Visit team");
  });

  test("with the page switched off there is no Permissions tab", async ({ page }) => {
    await open(page, PERMISSIONS, { switches: "off" });
    await expect(page.getByText("This page isn’t here.")).toBeVisible();
  });
});

for (const size of ["phone", "desktop"] as const) {
  test.describe(`see the page as, on a ${size}`, () => {
    test.use({ viewport: SIZES[size] });

    test("one of their customers opens as they get it, for looking only", async ({ page }) => {
      await open(page, PERMISSIONS);
      if (size === "phone") await page.getByRole("list", { name: "People", exact: true }).getByRole("button", { name: /Ploy/ }).tap();
      else await page.getByRole("columnheader").getByRole("button", { name: /Ploy/ }).tap();
      await page.getByRole("dialog", { name: "Ploy" }).getByRole("button", { name: "See the page as Ploy" }).tap();
      const seen = page.getByRole("dialog", { name: "The page as Ploy" });
      await seen.getByRole("region", { name: "Today’s customers for them" }).getByRole("button", { name: /Nicha Sutham/ }).tap();
      await expect(seen.getByRole("heading", { name: "Nicha Sutham" })).toBeVisible();
      await expect(seen.getByRole("list", { name: "Steps" })).toBeVisible();
      // Their tabs and switches: no Money tab for Ploy.
      await expect(seen.getByRole("list", { name: "Their tabs" })).not.toContainText("Money");
      await fits(page, "[data-testid=see-as]");
      await page.screenshot({ path: test.info().outputPath("see-as-customer.png") });
      await seen.getByRole("button", { name: "Back to their list" }).tap();
      await expect(seen.getByRole("region", { name: "Where they start" })).toBeVisible();
    });
  });
}

test("coming back to the page: it stays while the end it knows is ahead, and from then shows nothing until the server answers", async ({ page }) => {
  await page.setViewportSize(SIZES.ipad);
  await open(page, "/admin/customers/nicha", { as: "therapist" });
  const name = page.getByRole("heading", { name: /Nicha Sutham/ });
  await expect(name).toBeVisible({ timeout: 30_000 });
  const comeBack = (answer: unknown) => page.evaluate((value) => {
    (window as unknown as { visitFixture: { answer(name: string, value: unknown): void } }).visitFixture.answer("visits/access:until", value ?? undefined);
    window.dispatchEvent(new Event("focus"));
  }, answer);
  await page.getByRole("button", { name: "Form", exact: true }).first().tap();
  const panel = page.getByRole("dialog");
  await expect(panel).toBeVisible();
  const before = await page.locator("[data-slot=dialog-content], [role=dialog]").count();

  // No answer yet, and the end the server last named is far off: nothing changes.
  await comeBack(null);
  await expect(panel).toBeVisible();
  await expect(page.getByText("One moment…")).toHaveCount(0);

  // An end that is nearly there, then silence: from that end on nothing shows, the open panel included.
  await comeBack({ now: 0, until: 2_000, customerId: null });
  await page.evaluate(() => (window as unknown as { visitFixture: { answer(name: string, value: unknown): void } }).visitFixture.answer("visits/access:until", undefined));
  await expect(page.getByText("One moment…")).toBeVisible();
  await expect(panel).toBeHidden();
  await expect(page.getByText(/Nicha Sutham/).locator("visible=true").filter({ hasNot: page.locator("aside") })).toHaveCount(0);
  await page.screenshot({ path: test.info().outputPath("asking.png") });

  await page.evaluate(() => (window as unknown as { visitFixture: { answer(name: string, value: unknown): void } }).visitFixture.answer("visits/access:until", { now: 0, until: 3_600_000, customerId: null }));
  await expect(panel).toBeVisible();
  expect(await page.locator("[data-slot=dialog-content], [role=dialog]").count()).toBe(before);
  await page.keyboard.press("Escape");
  await expect(name).toBeVisible();
});

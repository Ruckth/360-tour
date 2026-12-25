import { expect, test, type Page } from "@playwright/test";

/*
 * What only the joined page has to get right: whose page every tab is, one figure for what is owed, and cards
 * that keep a readable width beside today's list.
 */
const open = (person: string, path: string) => `/tests/browser/customer-visit.html?switches=all&as=${person}&path=${encodeURIComponent(path)}`;
const at = async (page: Page, person: string, path: string) => {
  await page.goto(open(person, path));
  await page.locator("[data-fixture-ready]").waitFor({ state: "attached", timeout: 60_000 });
};
const sideways = (page: Page) => page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);

for (const width of [390, 1280]) {
  test(`every tab says whose it is, and Profile owes what Money says, at ${width} px`, async ({ page }) => {
    // Four page loads.
    test.setTimeout(150_000);
    await page.setViewportSize({ width, height: 844 });
    for (const tab of ["files", "money", "profile"]) {
      await at(page, "owner", `/admin/customers/nicha?tab=${tab}`);
      // One header above the tabs, and the name nowhere else.
      await expect(page.getByRole("heading", { level: 1, name: "Nicha Sutham" })).toBeVisible({ timeout: 30_000 });
      await expect(page.getByRole("main").getByText("Thai massage, 60 min. 10:00, Mali")).toBeVisible();
      expect(await sideways(page)).toBeLessThanOrEqual(0);
    }
    const numbers = page.getByLabel("Customer numbers");
    await expect(numbers).toContainText("To pay฿1,500");
    await expect(numbers).not.toContainText("Unpaid");

    // Without `money`: no figure at all.
    await at(page, "nurse", "/admin/customers/nicha?tab=profile");
    await expect(page.getByRole("heading", { level: 1, name: "Nicha Sutham" })).toBeVisible({ timeout: 30_000 });
    await expect(page.getByRole("tab", { name: "Activity" })).toBeVisible();
    await expect(page.locator("body")).not.toContainText("Unpaid");
    await expect(page.locator("body")).not.toContainText("To pay฿");
  });
}

// With the menu as its rail below 1536 px there is room for both columns at 1280.
for (const [width, columns] of [[1280, 2], [1440, 2]] as const) {
  test(`the cards have two columns beside today's list at ${width} px`, async ({ page }) => {
    await page.setViewportSize({ width, height: 844 });
    await at(page, "owner", "/admin/customers/nicha");
    const side = page.locator("[data-column='side']");
    await expect(side).toBeVisible({ timeout: 30_000 });
    const main = (await page.locator("[data-column='main']").boundingBox())!, box = (await side.boundingBox())!;
    expect(box.x > main.x + main.width / 2 ? 2 : 1).toBe(columns);
    expect(box.width).toBeGreaterThanOrEqual(256);
    expect(await sideways(page)).toBeLessThanOrEqual(0);
  });
}

test.describe("on a touch phone", () => {
  test.use({ hasTouch: true, isMobile: true, viewport: { width: 390, height: 844 } });

  test("the page's tabs and \"To pay only\" are 44 px targets, the tabs on one line", async ({ page }) => {
    await at(page, "owner", "/admin/customers/nicha");
    const tabs = page.getByRole("navigation", { name: "Customer page" }).getByRole("link");
    await expect(tabs).toHaveCount(4, { timeout: 30_000 });
    // All in one reading: the header above them may still be coming in.
    const boxes = await tabs.evaluateAll((all) => all.map((tab) => tab.getBoundingClientRect().toJSON() as { y: number; width: number; height: number }));
    for (const box of boxes) expect(Math.min(box.width, box.height)).toBeGreaterThanOrEqual(44);
    expect(new Set(boxes.map((box) => Math.round(box.y))).size, JSON.stringify(boxes)).toBe(1);
    expect(await sideways(page)).toBeLessThanOrEqual(0);

    await at(page, "owner", "/admin/customers");
    await page.getByRole("button", { name: /Filter and sort/ }).click();
    const only = page.locator("label").filter({ hasText: "To pay only" });
    await expect(only).toBeVisible({ timeout: 30_000 });
    const box = (await only.boundingBox())!;
    expect(Math.min(box.width, box.height)).toBeGreaterThanOrEqual(44);
  });
});

const columns = async (page: Page) => {
  const main = page.locator("[data-column='main']"), side = page.locator("[data-column='side']");
  await expect(side.getByRole("region", { name: "Photos and files" })).toBeVisible({ timeout: 30_000 });
  const grid = (await side.locator("..").boundingBox())!;
  return { main, side, whole: async () => Math.round((await side.boundingBox())!.width) === Math.round(grid.width) };
};

test("a column with nothing drawn in it gives its width away until the customer agrees", async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 844 });
  await at(page, "owner", "/admin/customers/somchai");
  const before = await columns(page);
  await expect(before.main).toBeHidden();
  await expect.poll(before.whole).toBe(true);
  // Records on and nothing hidden from the owner: there really are none.
  await expect(before.side.getByText("No files yet")).toBeVisible();

  await page.getByRole("button", { name: "Ask the customer" }).click();
  const ask = page.getByRole("dialog", { name: "Agreement to keep health records" });
  const languages = ask.getByRole("group", { name: "Customer’s language" }).getByRole("button");
  // None is chosen for the customer, and nobody can agree before the wording shows.
  await expect(languages).not.toHaveCount(0);
  await expect(languages.and(page.locator("[aria-pressed='true']"))).toHaveCount(0);
  await expect(ask.getByRole("button", { name: "Customer agreed in person" })).toBeDisabled();
  for (const box of await languages.evaluateAll((all) => all.map((node) => node.getBoundingClientRect()))) expect(Math.min(box.width, box.height)).toBeGreaterThanOrEqual(44);
  await ask.getByRole("button", { name: "English" }).click();
  await expect(ask.getByRole("article")).toBeVisible();
  await ask.getByRole("button", { name: "Customer agreed in person" }).click();

  await expect(before.main).toBeVisible();
  await expect.poll(before.whole).toBe(false);
});

test("with health records off, the empty column is gone and an owner's empty files say there are none to show", async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 844 });
  const off = (person: string) => page.goto(`/tests/browser/customer-visit.html?switches=on&as=${person}&path=${encodeURIComponent("/admin/customers/somchai")}`);
  await off("owner");
  const owner = await columns(page);
  await expect(owner.main).toBeHidden();
  await expect.poll(owner.whole).toBe(true);
  // Older health files may be kept and hidden, so the card doesn't say there never were any.
  await expect(owner.side.getByText("No files to show")).toBeVisible();
  await page.getByRole("navigation", { name: "Customer page" }).getByRole("link", { name: "Files" }).click();
  await expect(page.getByRole("main").getByText("No files to show")).toBeVisible({ timeout: 30_000 });
  // Someone a kind of file is closed to is told no more than before.
  await off("therapist");
  await expect(page.getByRole("region", { name: "Photos and files" }).getByText("No files you can open.")).toBeVisible({ timeout: 30_000 });
});

test("Settings stands at the foot of today's list for people who set the page up", async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 844 });
  await at(page, "owner", "/admin/customers/nicha");
  const list = page.getByRole("complementary", { name: "Today’s visits" });
  await expect(list.getByRole("link", { name: "Settings", exact: true })).toHaveAttribute("href", "/admin/customers/settings", { timeout: 30_000 });
  await at(page, "nurse", "/admin/customers/nicha");
  await expect(list.getByRole("searchbox", { name: "Search today" })).toBeVisible({ timeout: 30_000 });
  await expect(list.getByRole("link", { name: "Settings", exact: true })).toHaveCount(0);
});

test("To chase is worked out, and agrees with To pay where a bill is open", async ({ page }) => {
  test.setTimeout(150_000);
  for (const [who, owed] of [["james", "29,400"], ["nicha", "1,500"], ["tom", "2,800"]] as const) {
    await at(page, "owner", `/admin/customers/${who}?tab=money`);
    await expect(page.getByRole("main")).toContainText(`In total ฿${owed}`, { useInnerText: false, timeout: 30_000 });
    await at(page, "owner", `/admin/customers/${who}?tab=profile`);
    await expect(page.getByLabel("Customer numbers")).toContainText(`To pay฿${owed}`, { timeout: 30_000 });
    // Only Tom's is on a bill, which is what To chase follows up: James pays at check-out, Nicha after today's massage.
    if (who === "tom") await expect(page.getByRole("list", { name: /^To chase for/ })).toContainText("Checkout balance");
    else await expect(page.getByText(/^Nothing to chase\./)).toBeVisible();
    await expect(page.getByText("Updating…")).toHaveCount(0);
  }
});

test("dark mode asks the browser for light icons in Record refund's time field", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto(`${open("owner", "/admin/customers/nicha?tab=money")}&theme=dark`);
  await page.getByRole("button", { name: /R-\d+/ }).first().click({ timeout: 60_000 });
  await page.getByRole("button", { name: /^Refund Receipt/ }).click();
  const time = page.getByLabel("Time (Bangkok)");
  await expect(time).toBeVisible();
  expect(await time.evaluate((input) => getComputedStyle(input).colorScheme)).toBe("dark");
});

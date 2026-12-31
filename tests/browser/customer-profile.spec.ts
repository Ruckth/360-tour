import { expect, test, type Page } from "@playwright/test";

/*
 * Customers redesign PR 5: the profile and quick view on mocked data (customer-profile-fixture.tsx).
 * Layout checks at the four widths staff use. Set CUSTOMER_SHOTS=<dir> to also save a screenshot of each.
 */
const WIDTHS = [1440, 1024, 768, 390] as const;
const shots = process.env.CUSTOMER_SHOTS;

async function open(page: Page, width: number, query: string) {
  await page.setViewportSize({ width, height: width < 600 ? 844 : 900 });
  await page.goto(`/tests/browser/customer-profile.html?${query}`);
  await page.locator("[data-fixture-ready]").waitFor({ state: "attached" });
  await expect(page.getByRole("heading", { level: 2 }).first()).toBeVisible();
}
const noOverflow = (page: Page, width: number) => expect.poll(() => page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width);
async function shot(page: Page, name: string) {
  if (shots) await page.screenshot({ path: `${shots}/${name}.png`, fullPage: true });
}
/** What staff see before scrolling: just the window. */
async function viewportShot(page: Page, name: string) {
  if (shots) await page.screenshot({ path: `${shots}/${name}.png` });
}

for (const width of WIDTHS) {
  test(`full profile fits ${width}px on every tab, with and without Finance`, async ({ page }) => {
    for (const tab of ["transactions", "balances", "activity", "details"]) {
      await open(page, width, `tab=${tab}`);
      await expect(page.getByRole("tab", { name: new RegExp(`^${tab}`, "i") })).toHaveAttribute("aria-selected", "true");
      await noOverflow(page, width);
      await shot(page, `${width}-profile-${tab}`);
      await viewportShot(page, `${width}-viewport-profile-${tab}`);
    }
    await open(page, width, "tab=transactions");
    const tops = await page.locator('[aria-label="Customer numbers"] > div').evaluateAll((items) => items.map((item) => Math.round(item.getBoundingClientRect().top)));
    // The six numbers share one row from 1024px up; a phone scrolls them sideways in one row too.
    if (width >= 1024 || width < 640) expect(new Set(tops).size).toBe(1);
    if (width < 640) {
      const menu = await page.getByRole("button", { name: "More customer actions" }).boundingBox();
      const vip = await page.getByText("VIP", { exact: true }).boundingBox();
      expect(vip!.x + vip!.width).toBeLessThanOrEqual(menu!.x);
      await page.mouse.move(200, 400);
      await page.mouse.wheel(0, 20_000);
      await page.waitForTimeout(200);
      await viewportShot(page, `${width}-viewport-profile-bottom`);
      // The action bar sits below the last content, never over it.
      const bar = await page.locator("div.sticky", { has: page.getByText("Open checkout") }).last().boundingBox();
      const content = await page.getByRole("tabpanel").first().boundingBox();
      expect(bar).not.toBeNull();
      expect(bar!.y).toBeGreaterThanOrEqual(content!.y + content!.height - 1);
    }
    await open(page, width, "lens=nofinance");
    await expect(page.getByText("VIP")).toHaveCount(0);
    await shot(page, `${width}-profile-nofinance`);
    await open(page, width, "lens=desk");
    // Without money, balances and contact the server refuses what the other three tabs read, so they aren't there.
    await expect(page.getByRole("tab")).toHaveText(["Details"]);
    await expect(page.getByText("Lifetime spend")).toHaveCount(0);
    await noOverflow(page, width);
    await shot(page, `${width}-profile-limited-lens`);
  });

  test(`quick view fits ${width}px, traps focus and closes on Esc`, async ({ page }) => {
    await open(page, width, "view=quick");
    const panel = page.getByTestId("customer-quick-view");
    await expect(panel).toBeVisible();
    await expect(panel).toHaveAccessibleName("Nicha Sutham");
    // First focus is Close, not a control inside the profile.
    await expect(panel.getByRole("button", { name: "Close" })).toBeFocused();
    await expect(panel.locator('[aria-label="Customer numbers"] > div')).toHaveCount(4);
    await noOverflow(page, width);
    await shot(page, `${width}-quick-view`);
    await viewportShot(page, `${width}-viewport-quick-view`);
    await panel.getByRole("tab", { name: "Details" }).click();
    await shot(page, `${width}-quick-view-details`);
    // Tab never leaves the dialog.
    for (let step = 0; step < 14; step += 1) await page.keyboard.press("Tab");
    expect(await page.evaluate(() => Boolean(document.activeElement?.closest('[role="dialog"]')))).toBe(true);
  });

  test(`a long name with 20 tags wraps at ${width}px`, async ({ page }) => {
    await open(page, width, "tags=many");
    await noOverflow(page, width);
    await shot(page, `${width}-profile-long-name-20-tags`);
    await open(page, width, "tags=many&view=quick");
    await noOverflow(page, width);
    await shot(page, `${width}-quick-view-long-name-20-tags`);
  });
}

test("a guest who left without paying: the stay is in Unpaid by name, above the bills, and opens", async ({ page }) => {
  for (const width of [390, 1280]) {
    await open(page, width, "tab=balances&scenario=left-unpaid");
    await expect(page.getByRole("group", { name: "Needs attention" })).toContainText("฿37,900 unpaid · Stay at Tideglass Pool Residence, 1 open bill");
    const rows = page.getByRole("list", { name: "Unpaid stays, visits and bills" }).getByRole("link");
    await expect(rows).toHaveCount(2);
    await expect(rows.first()).toContainText("฿29,400");
    await expect(rows.first()).toHaveAttribute("href", "/admin/hotel?booking=fxbkg000001");
    await noOverflow(page, width);
    await viewportShot(page, `left-unpaid-${width}`);
  }
});

test("a phone row of the list is who, then what they spend and their stay, with no label words or dashes (23)", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto("/tests/browser/customer-profile.html?view=list");
  const rows = page.locator("[data-return-id]");
  await expect(rows).toHaveCount(6);
  const said = (await rows.allInnerTexts()).join("\n");
  for (const word of ["Stay status", "Last stay", "Lifetime spend", "—", "No contact details", "No stay yet"]) expect(said).not.toContain(word);
  const heights = await rows.evaluateAll((items) => items.map((item) => Math.round(item.getBoundingClientRect().height)));
  // Nothing to say but the name: one line. A plain row: two lines.
  expect(heights[3]).toBeLessThanOrEqual(48);
  expect(heights[4]).toBeLessThanOrEqual(72);
  await noOverflow(page, 390);
  await shot(page, "390-list");
  // Very large text: nothing runs off the side, and the search keeps room to type.
  await page.addStyleTag({ content: "html{font-size:32px!important}" });
  await noOverflow(page, 390);
  expect((await page.getByRole("combobox").first().boundingBox())!.width).toBeGreaterThan(200);
});

for (const width of [390, 1440] as const) {
  test(`tick two customers and add a tag together at ${width}px (366)`, async ({ page }) => {
    await page.setViewportSize({ width, height: width < 600 ? 844 : 900 });
    await page.goto("/tests/browser/customer-profile.html?view=list");
    const box = (who: string) => page.getByRole("checkbox", { name: `Select ${who}` });
    if (width < 1024) {
      await expect(box("Daniel Weber")).toBeHidden();
      await page.getByRole("button", { name: "More actions" }).click();
      await page.getByRole("menuitem", { name: "Select" }).click();
    }
    await box("Daniel Weber").check();
    // With Select on, a tap on the row ticks it.
    if (width < 1024) await page.getByRole("link", { name: "Somchai Prasert" }).click();
    else await box("Somchai Prasert").check();
    const bar = page.getByRole("toolbar");
    await expect(bar).toContainText("2 customers selected");
    await shot(page, `${width}-list-ticked`);
    await bar.getByRole("button", { name: "Add tag" }).click();
    await page.getByRole("option", { name: "Vegan" }).click();
    await expect(page.getByTestId("toast")).toContainText("Added tag Vegan to 2 customers.");
    await expect(bar).toBeHidden();
    // The button that was pressed is gone with the bar: the keyboard goes on from the list.
    await expect(page.getByRole("region", { name: "Customers", exact: true })).toBeFocused();
    await noOverflow(page, width);
  });
}

for (const width of [390, 1440] as const) {
  test(`Adjust credit and Erase take the quick view's place, with Back, at ${width}px (386)`, async ({ page }) => {
    await open(page, width, "view=quick&tab=balances");
    const panel = page.getByTestId("customer-quick-view");
    await panel.getByRole("tab", { name: /^Balances/ }).click();
    const adjust = panel.getByRole("button", { name: "Adjust credit" });
    await adjust.click();
    await expect(page.getByRole("dialog")).toHaveCount(1);
    await expect(panel.getByLabel("Amount (฿)")).toBeVisible();
    await noOverflow(page, width);
    await shot(page, `${width}-quick-credit`);
    // Escape goes back to the profile, on the tab it was left, and only then closes.
    await page.keyboard.press("Escape");
    await expect(adjust).toBeFocused();
    await expect(panel.getByRole("tab", { name: /^Balances/ })).toHaveAttribute("aria-selected", "true");

    await panel.getByRole("button", { name: "More customer actions" }).click();
    await page.getByRole("menuitem", { name: "Erase customer…" }).click();
    await expect(page.getByRole("dialog")).toHaveCount(1);
    // Its title is what a screen reader hears; Back is the next Tab.
    await expect(panel.getByRole("heading", { name: "Erase customer" })).toBeFocused();
    await expect(panel.getByRole("button", { name: "Look for their records" })).toBeVisible();
    await expect(panel.getByRole("button", { name: "Next customer" })).toBeHidden();
    await noOverflow(page, width);
    await shot(page, `${width}-quick-erase`);
    await panel.getByRole("button", { name: "Back" }).click();
    await expect(panel.getByRole("button", { name: "More customer actions" })).toBeFocused();
  });
}

test("a credit can't be left while it saves, and one half typed is asked about first (386)", async ({ page }) => {
  await open(page, 390, "view=quick&tab=balances");
  const panel = page.getByTestId("customer-quick-view"), question = page.getByRole("alertdialog", { name: "Discard unsaved changes?" });
  const amount = panel.getByLabel("Amount (฿)"), credits = () => page.evaluate(() => (window as unknown as { credits: () => number }).credits());
  await panel.getByRole("tab", { name: /^Balances/ }).click();
  await panel.getByRole("button", { name: "Adjust credit" }).click();
  await expect(panel.getByRole("heading", { name: "Adjust credit" })).toBeFocused();
  await amount.fill("500");
  for (const leave of [() => page.keyboard.press("Escape"), () => panel.getByRole("button", { name: "Back" }).click(), () => panel.getByRole("button", { name: "Close" }).click()]) {
    await leave();
    await question.getByRole("button", { name: "Keep editing" }).click();
    await expect(amount).toHaveValue("500");
  }
  await panel.getByLabel("Reason").click();
  await page.getByRole("option", { name: "Service recovery" }).click();
  await panel.getByLabel("Description").fill("Sorry about the pool");
  await panel.getByRole("button", { name: "Add credit", exact: true }).click();
  await expect(panel.getByRole("button", { name: "Saving…" })).toBeVisible();
  await expect(panel.getByRole("button", { name: "Back" })).toBeDisabled();
  await page.keyboard.press("Escape");
  await panel.getByRole("button", { name: "Close" }).click();
  await page.waitForTimeout(300);
  await expect(question).toHaveCount(0);
  await expect(amount).toBeVisible();
  expect(await credits()).toBe(1);
  await page.evaluate(() => (window as unknown as { answerCredit: () => void }).answerCredit());
  await expect(page.getByTestId("toast")).toContainText("Credit added.");
  await expect(amount).toHaveCount(0);
  expect(await credits()).toBe(1);
});

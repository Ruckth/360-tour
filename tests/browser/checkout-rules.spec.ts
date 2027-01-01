import { expect, test, type Locator, type Page } from "@playwright/test";

/*
 * Settings › Checkout rules on its fixture (checkout-rules-fixture.tsx), whose in-memory server
 * refuses the way convex/commerce/settings.ts and tills.ts do.
 */
async function open(page: Page, query = "") {
  await page.goto(`/tests/browser/checkout-rules.html?path=/admin/settings&tab=checkoutRules${query}`);
  await page.locator("[data-fixture-ready]").waitFor();
  await expect(page.getByTestId("checkout-rules")).toBeVisible();
}
const dialog = (page: Page) => page.getByTestId("rules-dialog");
const products = (page: Page) => page.getByTestId("switch-products");
async function confirmWith(page: Page, button: string, reason?: string) {
  if (reason) await dialog(page).getByRole("button", { name: reason, exact: true }).click();
  await dialog(page).getByRole("button", { name: button, exact: true }).click();
}

test.use({ viewport: { width: 1180, height: 820 } });

test("owner: Products goes Off → Managers only → Off, with a reason each time and no other step first", async ({ page }) => {
  await open(page);
  const managers = products(page).getByRole("radio", { name: "Managers only" });
  await managers.click();
  await expect(dialog(page)).toContainText("Switch Products to Managers only?");
  await confirmWith(page, "Switch to Managers only", "Desk rehearsal");
  await expect(managers).toHaveAttribute("aria-checked", "true");
  await expect(page.getByTestId("toast")).toHaveText(/Products: Managers only/);
  expect(JSON.parse((await page.locator("body").getAttribute("data-submission"))!)).toMatchObject({ reason: "Desk rehearsal", switches: { products: "managers" } });
  // What checkout can sell leads the page.
  const order = await page.locator('[data-testid="sale-switches"], [data-testid="checkout-tills"]').evaluateAll((nodes) => nodes.map((node) => node.getAttribute("data-testid")));
  expect(order).toEqual(["sale-switches", "checkout-tills"]);

  // Lowering is instant (rollback step 1): the reason is ready, one tap to confirm.
  await products(page).getByRole("radio", { name: "Off" }).click();
  await expect(dialog(page)).toContainText("What was already sold keeps working");
  await confirmWith(page, "Switch to Off");
  await expect(products(page).getByRole("radio", { name: "Off" })).toHaveAttribute("aria-checked", "true");
});

test("a till with an open payment can't be retired; once it is finished it can, and leaves the list", async ({ page }) => {
  await open(page);
  const tills = page.getByTestId("checkout-tills");
  await expect(tills.getByRole("listitem")).toHaveCount(2);
  await expect(tills.getByRole("listitem").filter({ hasText: "This device" })).toContainText("Till DESK0001");
  const openPayment = (on: boolean) => page.evaluate((value) => (window as unknown as { fixture: { openPayment(on: boolean): void } }).fixture.openPayment(value), on);
  await openPayment(true);
  await tills.getByRole("button", { name: "Retire Till POOL0002?" }).click();
  await expect(dialog(page)).toContainText("this can't be undone");
  await confirmWith(page, "Retire till");
  await expect(dialog(page).getByTestId("rules-refusal")).toHaveText("Finish this till's open payments first.");
  // Behind the dialog, so hidden from the accessibility tree.
  await expect(tills.getByRole("listitem", { includeHidden: true })).toHaveCount(2);

  await openPayment(false);
  await confirmWith(page, "Retire till");
  await expect(dialog(page)).toHaveCount(0);
  await expect(page.getByTestId("toast")).toContainText("Till retired");
  await expect(tills.getByRole("listitem")).toHaveText([/Till DESK0001/]);
});

test("before any device opened Checkout, the tills say how one is made", async ({ page }) => {
  await open(page, "&tills=none");
  await expect(page.getByTestId("checkout-tills")).toContainText("No till yet. A device becomes one when it opens Checkout.");
});

test("a rule changed on another screen keeps the draft, refuses the stale save and loads the current rules", async ({ page }) => {
  await open(page);
  const refund = page.getByRole("textbox", { name: "Full refund if unused within" });
  await refund.fill("14");
  await expect(page.getByTestId("rules-save-bar")).toContainText("1 change not saved");
  await page.evaluate(() => (window as unknown as { fixture: { otherScreen(): void } }).fixture.otherScreen());
  await expect(page.getByTestId("rules-stale")).toContainText("These rules changed on another screen.");
  await expect(refund).toHaveValue("14");

  await page.getByTestId("rules-save-bar").getByRole("button", { name: "Save", exact: true }).click();
  await expect(dialog(page).getByTestId("rules-diff")).toContainText("Full refund if unused within · 7 days");
  await confirmWith(page, "Save", "Policy change");
  await expect(dialog(page).getByTestId("rules-refusal")).toHaveText("This changed on another screen. Check the new details and try again.");
  await dialog(page).getByRole("button", { name: "Cancel" }).click();

  await page.getByRole("button", { name: "Load current rules" }).click();
  await expect(refund).toHaveValue("7");
  await expect(page.getByRole("textbox", { name: "Validity · vouchers" })).toHaveValue("90");
  await refund.fill("14");
  await page.getByTestId("rules-save-bar").getByRole("button", { name: "Save", exact: true }).click();
  await confirmWith(page, "Save", "Policy change");
  await expect(dialog(page)).toHaveCount(0);
  await expect(page.getByTestId("toast")).toHaveText(/Saved · added to History/);
  await expect(page.getByTestId("rules-save-bar")).toHaveCount(0);
  const latest = page.getByTestId("rules-history").getByTestId("history-entry").first();
  await expect(latest).toContainText("Checkout rules changed");
  await expect(latest).toContainText("Full refund if unused within: 7 days → 14 days");
  await expect(latest).toContainText("Policy change");
});

test("a manager reads the rules and retires a till but can't change sales or the rules", async ({ page }) => {
  await open(page, "&role=manager");
  await expect(products(page).getByRole("radio")).toHaveCount(0);
  await expect(products(page)).toContainText("Off");
  const refund = page.getByRole("textbox", { name: "Full refund if unused within" });
  await expect(refund).toHaveValue("7");
  await expect(refund).toHaveAttribute("readonly", "");
  await expect(page.getByTestId("terms-form")).toContainText("Only the owner can change these rules.");
  await expect(page.getByTestId("read-only-banner")).toHaveCount(0);
  await page.getByRole("button", { name: "Retire Till POOL0002?" }).click();
  await confirmWith(page, "Retire till");
  await expect(page.getByTestId("checkout-tills").getByRole("listitem")).toHaveText([/Till DESK0001/]);
});

const controls = 'button, a[href], input, [role=radio]';
async function smallTargets(scope: Locator) {
  return scope.locator(controls).evaluateAll((elements) => elements.flatMap((element) => {
    const box = element.getBoundingClientRect();
    if (!box.width || !box.height || getComputedStyle(element).visibility === "hidden" || element.closest("[inert]")) return [];
    return box.width >= 43.9 && box.height >= 43.9 ? [] : [`${element.textContent?.trim() || element.getAttribute("aria-label")} ${box.width}×${box.height}`];
  }));
}

test("owner creates a plan and can stop and resume selling it", async ({ page }) => {
  await open(page);
  const plans = page.getByTestId("membership-plans");
  await plans.getByRole("button", { name: "Add plan" }).click();
  const form = plans.getByRole("form", { name: "New plan" });
  expect(await smallTargets(form)).toEqual([]);
  await form.getByRole("textbox", { name: "Name" }).fill("Silver");
  await form.getByRole("textbox", { name: "Price (฿)" }).fill("1500");
  await form.getByRole("checkbox", { name: "Products" }).check();
  await form.getByRole("button", { name: "Add plan" }).click();
  await expect(page.getByTestId("toast")).toContainText("Silver plan added.");
  const silver = plans.getByRole("listitem").filter({ hasText: "Silver" });
  await expect(silver).toContainText("10% off services and products");
  await silver.getByRole("button", { name: "Stop selling" }).click();
  await expect(silver).toContainText("Not sold");
  await silver.getByRole("button", { name: "Sell again" }).click();
  await expect(silver.getByRole("button", { name: "Stop selling" })).toBeVisible();
});

for (const viewport of [{ width: 390, height: 844 }, { width: 820, height: 1180 }, { width: 1180, height: 820 }, { width: 1440, height: 900 }]) {
  test.describe(`${viewport.width}px`, () => {
    test.use({ viewport, hasTouch: true, isMobile: viewport.width < 1440 });
    test("44 × 44 targets, visible focus and no sideways scroll", async ({ page }) => {
      await open(page);
      const section = page.getByTestId("checkout-rules");
      expect(await smallTargets(section)).toEqual([]);
      expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
      await products(page).getByRole("radio", { name: "Off" }).focus();
      await page.keyboard.press("ArrowRight");
      const focused = page.locator(":focus");
      await expect(focused).toHaveText("Managers only");
      expect(await focused.evaluate((node) => getComputedStyle(node).boxShadow)).not.toBe("none");
      await products(page).getByRole("radio", { name: "Managers only" }).click();
      expect(await smallTargets(dialog(page))).toEqual([]);
      const box = await dialog(page).getByRole("button", { name: "Switch to Managers only" }).boundingBox();
      expect(box!.y + box!.height).toBeLessThanOrEqual(viewport.height);
    });
  });
}

// PR #93 round-1 audit, major 8: the success notice never covers the rollback confirmation on a phone.
test.describe("390px rollback", () => {
  test.use({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true });
  test("turning a kind Off right after a change takes the second tap at once", async ({ page }) => {
    await open(page);
    await products(page).getByRole("radio", { name: "Everyone" }).click();
    await confirmWith(page, "Switch to Everyone", "Desk rehearsal");
    await expect(page.getByTestId("toast")).toHaveText(/Products: Everyone/);
    await products(page).getByRole("radio", { name: "Off" }).click();
    const confirm = dialog(page).getByRole("button", { name: "Switch to Off", exact: true });
    await expect(confirm).toBeVisible();
    // Round 2, blocker 2: Radix leaves the live notice outside its aria-hidden, so the notice itself
    // must step aside while any modal is open, wherever the dialog's buttons land.
    await expect(page.getByTestId("toast").getByText(/Products: Everyone/)).toBeHidden();
    const box = (await confirm.boundingBox())!;
    const hit = await page.evaluate(({ x, y }) => document.elementFromPoint(x, y)?.closest("[data-testid=rules-dialog]") !== null, { x: box.x + box.width / 2, y: box.y + box.height / 2 });
    expect(hit).toBe(true);
    // The auditor's direct tap at the button's centre, not a click that waits for actionability.
    const started = Date.now();
    await page.touchscreen.tap(box.x + box.width / 2, box.y + box.height / 2);
    await expect(dialog(page)).toHaveCount(0);
    await expect(products(page).getByRole("radio", { name: "Off" })).toHaveAttribute("aria-checked", "true");
    expect(Date.now() - started).toBeLessThan(2000);
    // The rule really changed on the server, and its notice returns once the dialog is gone.
    await expect(page.getByTestId("toast")).toHaveText(/Products: Off/);
    expect(await page.evaluate(() => (window as unknown as { fixture: { switches(): Record<string, string> } }).fixture.switches().products)).toBe("off");
  });
});

// Minor: a fine-pointer desktop gets the same 44 px chips and Close in the confirmation.
test.describe("1440px fine pointer", () => {
  test.use({ viewport: { width: 1440, height: 900 }, hasTouch: false });
  test("the confirmation's reason chips and Close are 44 px", async ({ page }) => {
    await open(page);
    await products(page).getByRole("radio", { name: "Managers only" }).click();
    expect(await smallTargets(dialog(page))).toEqual([]);
    const close = (await dialog(page).getByRole("button", { name: "Close" }).boundingBox())!;
    expect(Math.round(close.width)).toBeGreaterThanOrEqual(44);
    expect(Math.round(close.height)).toBeGreaterThanOrEqual(44);
  });
});

test("a package's life and the split of its price change with the rules, before anything is saved", async ({ page }) => {
  await open(page);
  const life = page.getByTestId("package-life").getByRole("listitem"), split = page.getByTestId("package-split").getByRole("img");
  await expect(life).toHaveText([/Day 0 · Sold.*฿5,400 paid/, /To day 7 · Nothing used.*฿5,400 back/, /To day 180 · 2 used.*฿3,240 back/, /After day 180 · 3 left over.*฿3,240 kept/]);
  await page.getByRole("radio", { name: "Forfeit unused sessions" }).click();
  await page.getByRole("textbox", { name: "Validity · packages" }).fill("90");
  await expect(life.last()).toHaveText(/After day 90 · 3 lost.*฿0 back/);
  await expect(split).toHaveAccessibleName("Gift voucher ฿500, Sessions ฿5,267.49, Products ฿1,132.51");
  await page.getByRole("radio", { name: "By normal price" }).click();
  await expect(split).toHaveAccessibleName(/^Gift voucher ฿442.88, /);
});

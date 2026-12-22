import { expect, test, type Locator, type Page } from "@playwright/test";

/*
 * A hidden count shows a line's expected number as its field is left. Nothing may move the focus while that happens: the
 * next thing the person taps or tabs to must have it. Real taps and hardware keys only; `fill` and a script's `focus()`
 * don't go through the focus change that once lost it.
 */
test.use({ viewport: { width: 390, height: 844 }, hasTouch: true });

const errors: string[] = [];
test.beforeEach(({ page }) => {
  errors.length = 0;
  page.on("pageerror", (error) => errors.push(error.message));
  page.on("console", (message) => { if (message.type() === "error") errors.push(message.text()); });
});
test.afterEach(() => expect(errors).toEqual([]));

async function open(page: Page, path: string) {
  await page.goto(`/tests/browser/stock.html?${new URLSearchParams({ path, as: "receiver" })}`);
  await page.locator("[data-signed-in=receiver]").waitFor();
}

/** Taps a field and types into it, key by key. */
async function tapAndType(page: Page, field: Locator, text: string) {
  await field.tap();
  await expect(field).toBeFocused();
  await page.keyboard.type(text);
  await expect(field).toHaveValue(text);
}

/** From the first line: the next line by tap, Tab and the keyboard's Next, back by Shift+Tab, then the reason and Post. */
async function walk(page: Page, sheet: Locator) {
  const fields = sheet.getByRole("textbox").and(sheet.locator("[id^=count-qty-]"));
  const [first, second, third] = [fields.nth(0), fields.nth(1), fields.nth(2)];
  await tapAndType(page, first, "999");
  await tapAndType(page, second, "998");
  await expect(first).toHaveValue("999");

  await page.keyboard.press("Tab");
  await expect(third).toBeFocused();
  await page.keyboard.type("997");
  await expect(third).toHaveValue("997");

  await page.keyboard.press("Shift+Tab");
  await expect(second).toBeFocused();
  await expect(second).toHaveValue("998");

  await first.tap();
  await expect(first).toBeFocused();
  await page.keyboard.press("Enter");
  await expect(second).toBeFocused();
}

/** Types a number that differs, then goes straight to the reason box and to Post. */
async function reasonThenPost(page: Page, sheet: Locator, lines: number) {
  const field = sheet.locator("[id^=count-qty-]").nth(lines - 1);
  await field.tap();
  await page.keyboard.press("ControlOrMeta+a");
  await page.keyboard.type("996");
  const reason = sheet.getByRole("textbox", { name: "Why is it different?" });
  await reason.tap();
  await expect(reason).toBeFocused();
  await page.keyboard.type("Shelf recount");
  await expect(reason).toHaveValue("Shelf recount");
  await page.waitForTimeout(600);
  await sheet.getByRole("button", { name: /^Post \d counts/ }).tap();
  await expect(page.getByTestId("toast").filter({ hasText: `${lines} items counted` })).toBeVisible();
}

test("the count sheet keeps the focus where the person puts it", async ({ page }) => {
  await open(page, "/admin/stock/balances?view=recount&job=count");
  const sheet = page.getByRole("dialog", { name: /^Count stock/ });
  await walk(page, sheet);
  await reasonThenPost(page, sheet, 3);
});

test("the card layout for three or fewer items keeps the focus where the person puts it", async ({ page }) => {
  await open(page, "/admin/stock/balances?view=recount");
  await page.getByRole("button", { name: "Select", exact: true }).tap();
  const boxes = page.locator("tbody").getByRole("checkbox");
  for (const i of [0, 1, 2]) await boxes.nth(i).tap();
  await page.getByRole("button", { name: "Count selected" }).tap();
  const sheet = page.getByRole("dialog", { name: /^Count stock/ });
  await expect(sheet.locator("table")).toHaveCount(0);
  await walk(page, sheet);
  await reasonThenPost(page, sheet, 3);
});

test("Tab from a count line to Post keeps the focus and shows the number before posting", async ({ page }) => {
  await open(page, "/admin/stock/balances?view=recount&job=count");
  const sheet = page.getByRole("dialog", { name: /^Count stock/ });
  await tapAndType(page, sheet.locator("[id^=count-qty-]").last(), "999");
  const post = sheet.getByRole("button", { name: /^(Post|Set)/ });
  for (let i = 0; i < 6 && !(await post.evaluate((node) => node === document.activeElement)); i++) await page.keyboard.press("Tab");
  await expect(post).toBeFocused();
  await expect(sheet.getByText(/→ 999/).first()).toBeVisible();
});

test("Count mode keeps the focus where the person puts it", async ({ page }) => {
  await open(page, "/admin/stock/balances?view=recount");
  await page.getByRole("button", { name: "Count mode" }).tap();
  const mode = page.getByRole("dialog", { name: /^Count mode|^Count summary/ });
  const field = mode.getByRole("textbox", { name: "Shelf count" });
  await tapAndType(page, field, "999");

  // Tab goes on to the next control in the page, not back to the dialog.
  await page.keyboard.press("Tab");
  await expect(mode.getByRole("button", { name: "Skip" })).toBeFocused();
  await page.keyboard.press("Shift+Tab");
  await expect(field).toBeFocused();

  // The page's own Next and Back.
  await mode.getByRole("button", { name: "Next" }).tap();
  await expect(field).toBeFocused();
  await page.keyboard.type("998");
  await expect(field).toHaveValue("998");
  await mode.getByRole("button", { name: "Back" }).tap();
  await expect(field).toBeFocused();
  await expect(field).toHaveValue("999");

  await mode.getByRole("button", { name: "Review (2)" }).tap();
  const reason = mode.getByRole("textbox", { name: "Why is it different?" });
  await reason.tap();
  await expect(reason).toBeFocused();
  await page.keyboard.type("Shelf recount");
  await page.waitForTimeout(600);
  await mode.getByRole("button", { name: /^Post 2 counts/ }).tap();
  await expect(page.getByTestId("toast").filter({ hasText: "2 items counted" })).toBeVisible();
});

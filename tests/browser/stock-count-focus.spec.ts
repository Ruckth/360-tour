import { expect, test, type Locator, type Page } from "@playwright/test";
import { rowAction } from "./helpers/row-menu";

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
// No camera button, wherever this runs: the Tab order here is the fields' own. The camera is stock-barcode.spec's.
test.beforeEach(({ page }) => page.addInitScript(() => { delete (window as { BarcodeDetector?: unknown }).BarcodeDetector; }));
test.afterEach(() => expect(errors).toEqual([]));

async function open(page: Page, path: string) {
  await page.goto(`/tests/browser/stock.html?${new URLSearchParams({ path, as: "receiver" })}`);
  await page.locator("[data-signed-in=receiver]").waitFor();
}

/**
 * A count typed at a person's speed. Keys sent all at once read as a handheld scanner: two such numbers with a Tab between
 * them can be taken for one code, which empties both boxes and leaves them.
 */
const typeCount = (page: Page, count: string) => page.keyboard.type(count, { delay: 120 });

/** Taps a field and types into it, key by key. */
async function tapAndType(page: Page, field: Locator, text: string) {
  await field.tap();
  await expect(field).toBeFocused();
  await typeCount(page, text);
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
  await typeCount(page, "997");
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
  await typeCount(page, "996");
  const reason = sheet.getByRole("textbox", { name: "Why is it different?" });
  // Chromium treats a tap within 300 ms of the last one as part of a double tap, and may leave the caret where it was.
  // Nobody types a number and reaches the next box that fast.
  await page.waitForTimeout(400);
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
  await typeCount(page, "998");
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

/** Holds the open-count lookup until `answer` is called, and counts how often it was asked. */
async function holdLookup(page: Page) {
  const waiting: (() => void)[] = [];
  let answered = false;
  let asked = 0;
  await page.route("**/__checkout-fixture", async (route) => {
    if (route.request().postData()?.includes("itemsInOpenCount")) {
      asked += 1;
      if (!answered) await new Promise<void>((resolve) => waiting.push(resolve));
    }
    await route.continue();
  });
  return { asked: () => asked, answer: () => { answered = true; waiting.splice(0).forEach((resolve) => resolve()); } };
}

/** Opens the count sheet for three selected lines, which asks about the open count only then. */
async function countThree(page: Page) {
  await page.getByRole("button", { name: "Select", exact: true }).tap();
  const boxes = page.locator("tbody").getByRole("checkbox");
  for (const i of [0, 1, 2]) await boxes.nth(i).tap();
  await page.getByRole("button", { name: "Count selected" }).tap();
  const sheet = page.getByRole("dialog", { name: /^Count stock/ });
  // Its lines come a moment after it.
  await sheet.locator("[id^=count-qty-]").first().waitFor();
  return sheet;
}

/** The page's fixture database, so a test can act as the lead while the person counts. Call before `open`. */
function database(page: Page) {
  let session = "";
  page.on("request", (request) => {
    if (request.url().endsWith("/__checkout-fixture")) session = (request.postDataJSON() as { session?: string }).session ?? session;
  });
  const call = async (method: string, ...args: unknown[]) => {
    const response = await page.request.post(new URL("/__checkout-fixture", page.url()).href, { data: { kind: "call", session, method, args } });
    if (!response.ok()) throw new Error(`${method}: ${await response.text()}`);
    return ((await response.json()) as { value: unknown }).value;
  };
  return {
    /** A lead cancels the branch's open round and starts one for the items of these count fields. */
    async holdInRound(fieldIds: string[], { blind = false } = {}) {
      const { branchId } = await call("branches") as { branchId: string };
      const { page: rounds } = await call("readFixtureQuery", "lead", "commerce/stockCount:listCounts", {
        branchId, paginationOpts: { numItems: 10, cursor: null },
      }) as { page: { _id: string; state: string }[] };
      const sessionId = rounds.find((round) => round.state !== "posted" && round.state !== "cancelled")!._id;
      await call("runFixtureMutation", "lead", "commerce/stockCount:cancelCount", { branchId, sessionId, reason: "Counting these instead" });
      await call("settle");
      await call("runFixtureMutation", "lead", "commerce/stockCount:startCount", {
        branchId, operationKey: "count-focus-round", blind, scope: { kind: "items", variantIds: fieldIds.map((id) => id.slice("count-qty-".length)) },
      });
      await call("settle");
    },
  };
}

const fieldIds = (fields: Locator) => fields.evaluateAll((nodes) => nodes.map((node) => node.id));

/** The post is refused by name for the held line; with that line emptied, the rest goes. */
async function postPastTheHeldLine(page: Page, sheet: Locator, held: Locator, name: string) {
  await page.waitForTimeout(600);
  await sheet.locator('button[type="submit"]').tap();
  await expect(sheet.getByRole("alert").filter({ hasText: "count them there" })).toContainText(name);
  await held.tap();
  await page.keyboard.press("ControlOrMeta+a");
  await page.keyboard.press("Backspace");
  await expect(held).toBeFocused();
  // The line that can be counted has been left now, so its difference and the reason show.
  await page.waitForTimeout(400);
  await sheet.getByRole("button", { name: "Shelf recount" }).tap();
  await page.waitForTimeout(600);
  await sheet.locator('button[type="submit"]').tap();
  await expect(sheet).toHaveCount(0);
  await expect(page.getByTestId("toast").filter({ hasText: " → " }).first()).toBeVisible();
}

test("typing through the lookup's answer in the count sheet keeps every digit on its line", async ({ page }) => {
  const lookup = await holdLookup(page);
  const server = database(page);
  await open(page, "/admin/stock/balances?view=recount");
  const sheet = await countThree(page);
  const fields = sheet.locator("[id^=count-qty-]");
  // At once, with the lookup still out.
  await expect(fields.first()).toBeFocused();
  const [first, second, third] = await fieldIds(fields);
  const name = (await sheet.locator("ul > li p").first().textContent())!;
  await server.holdInRound([first, second]);
  // A person's speed: digits closer together than 50 ms are a barcode scanner's.
  await page.keyboard.type("12", { delay: 120 });
  const typing = page.keyboard.type("3456", { delay: 120 });
  await page.waitForTimeout(150);
  lookup.answer();
  await typing;
  await expect(sheet.getByRole("status").filter({ hasText: "In the open count" })).toContainText(name);
  await expect(fields.first()).toBeFocused();
  await expect(fields.first()).toHaveValue("123456");
  // The other held line was blank and nobody was on it.
  await expect.poll(() => fieldIds(fields)).toEqual([first, third]);
  await tapAndType(page, fields.nth(1), "5");
  await expect(fields.first()).toHaveValue("123456");
  await postPastTheHeldLine(page, sheet, fields.first(), name);
});

test("a focused, untouched held line stays in the count sheet when the lookup answers", async ({ page }) => {
  const lookup = await holdLookup(page);
  const server = database(page);
  await open(page, "/admin/stock/balances?view=recount");
  const sheet = await countThree(page);
  const fields = sheet.locator("[id^=count-qty-]");
  await expect(fields.first()).toBeFocused();
  const [first, second, third] = await fieldIds(fields);
  await server.holdInRound([first, second]);
  await fields.nth(1).tap();
  lookup.answer();
  await expect.poll(() => fieldIds(fields)).toEqual([second, third]);
  await expect(fields.first()).toBeFocused();
  await page.keyboard.type("4");
  await expect(fields.first()).toHaveValue("4");
  await expect(fields.nth(1)).toHaveValue("");
  await tapAndType(page, fields.nth(1), "5");
  await postPastTheHeldLine(page, sheet, fields.first(), (await sheet.locator("ul > li p").first().textContent())!);
});

test("typing through the lookup's answer in Count mode keeps every digit on its item", async ({ page }) => {
  const lookup = await holdLookup(page);
  const server = database(page);
  await open(page, "/admin/stock/balances?view=recount");
  // The sheet tells which items these are.
  const sheet = await countThree(page);
  const [first, second] = await fieldIds(sheet.locator("[id^=count-qty-]"));
  await sheet.getByRole("button", { name: "Cancel" }).tap();
  await page.getByRole("button", { name: "Count mode" }).tap();
  const mode = page.getByRole("dialog", { name: /^Count mode|^Count summary/ });
  const field = mode.locator("#count-mode-input");
  await expect(field).toBeFocused();
  const item = mode.locator("p.text-xl");
  const name = (await item.textContent())!;
  const total = Number((await mode.getByRole("heading").textContent())!.split(" of ")[1]);
  await server.holdInRound([first, second]);
  // A person's speed: digits closer together than 50 ms are a barcode scanner's.
  await page.keyboard.type("12", { delay: 120 });
  const typing = page.keyboard.type("3456", { delay: 120 });
  await page.waitForTimeout(150);
  lookup.answer();
  await typing;
  await expect(mode.getByRole("heading")).toHaveText(`Count mode · 1 of ${total - 1}`);
  await expect(item).toHaveText(name);
  await expect(field).toBeFocused();
  await expect(field).toHaveValue("123456");
  await mode.getByRole("button", { name: "Next" }).tap();
  await expect(item).not.toHaveText(name);
  await page.keyboard.type("7");
  await mode.getByRole("button", { name: "Back" }).tap();
  await expect(field).toHaveValue("123456");
  // The held item is not one of those to review.
  await mode.getByRole("button", { name: "Review (1)" }).tap();
  await mode.getByRole("button", { name: "Shelf recount" }).tap();
  await page.waitForTimeout(600);
  await mode.locator('button[type="submit"]').tap();
  await expect(mode.getByRole("alert").filter({ hasText: "count them there" })).toContainText(name);
});

test("a held item on screen in Count mode stays until it is left", async ({ page }) => {
  const lookup = await holdLookup(page);
  const server = database(page);
  await open(page, "/admin/stock/balances?view=recount");
  const sheet = await countThree(page);
  const [first] = await fieldIds(sheet.locator("[id^=count-qty-]"));
  await sheet.getByRole("button", { name: "Cancel" }).tap();
  await page.getByRole("button", { name: "Count mode" }).tap();
  const mode = page.getByRole("dialog", { name: /^Count mode/ });
  const field = mode.locator("#count-mode-input");
  await expect(field).toBeFocused();
  const item = mode.locator("p.text-xl");
  const name = (await item.textContent())!;
  const total = Number((await mode.getByRole("heading").textContent())!.split(" of ")[1]);
  await server.holdInRound([first]);
  lookup.answer();
  await expect(mode.getByRole("status").filter({ hasText: "In the open count" })).toContainText(name);
  await expect(item).toHaveText(name);
  await expect(field).toBeFocused();
  await mode.getByRole("button", { name: "Next" }).tap();
  await expect(mode.getByRole("heading")).toHaveText(`Count mode · 1 of ${total - 1}`);
  await expect(item).not.toHaveText(name);
  await expect(mode.getByRole("button", { name: "Back" })).toBeDisabled();
});

test("the recount link waits for the lookup once, and the sheet opens with its lines", async ({ page }) => {
  const lookup = await holdLookup(page);
  await open(page, "/admin/stock/balances?view=recount&job=count");
  const sheet = page.getByRole("dialog", { name: /^Count stock/ });
  await expect.poll(lookup.asked).toBeGreaterThan(0);
  await expect(sheet).toHaveCount(0);
  const asked = lookup.asked();
  lookup.answer();
  await expect(sheet.locator("[id^=count-qty-]").first()).toBeFocused();
  expect(lookup.asked()).toBe(asked);
});

/** The height of each line, before anything is typed and after a long number is typed on the first and left. */
async function typeAndLeave(page: Page, lines: Locator, sheet: Locator) {
  const heights = () => lines.evaluateAll((nodes) => nodes.map((node) => node.getBoundingClientRect().height));
  const fields = sheet.locator("[id^=count-qty-]");
  await expect(fields.first()).toBeVisible();
  const before = await heights();
  await tapAndType(page, fields.first(), "99999");
  await fields.nth(1).tap();
  await expect(sheet.getByText(/→ 99999/)).toBeVisible();
  return { before, after: await heights() };
}

for (const width of [320, 360, 390]) {
  test(`leaving a field adds no height to the cards or the table at ${width} px`, async ({ page }) => {
    await page.setViewportSize({ width, height: 844 });
    await open(page, "/admin/stock/balances?view=recount");
    const cards = await countThree(page);
    const card = await typeAndLeave(page, cards.locator("ul > li"), cards);
    expect(card.after).toEqual(card.before);

    await open(page, "/admin/stock/balances?view=recount&job=count");
    const table = page.getByRole("dialog", { name: /^Count stock/ });
    const row = await typeAndLeave(page, table.locator("tbody tr"), table);
    expect(row.after).toEqual(row.before);
  });
}

/** Whether all of a button's words are inside it. */
const readable = (button: Locator) => button.evaluate((node) => {
  const words = document.createRange();
  words.selectNodeContents(node);
  const text = words.getBoundingClientRect(), box = node.getBoundingClientRect();
  return text.left >= box.left && text.right <= box.right && box.left >= 0 && box.right <= window.innerWidth;
});

test("the count sheet's post button reads in full at 390 px in every language", async ({ page }) => {
  test.setTimeout(90_000);
  const clipped: string[] = [];
  for (const locale of ["de", "en", "es", "fr", "hi", "it", "ja", "ko", "ru", "th", "zh-CN"]) {
    await page.goto(`/tests/browser/stock.html?${new URLSearchParams({ path: "/admin/stock/balances?view=recount&job=count", as: "receiver", locale })}`);
    await page.locator("[data-signed-in=receiver]").waitFor();
    const sheet = page.locator("[role=dialog]").filter({ has: page.locator("[id^=count-qty-]") });
    const fields = sheet.locator("[id^=count-qty-]");
    const submit = sheet.locator('button[type="submit"]');
    await expect(fields.first()).toBeFocused();
    const check = async (state: string) => {
      await page.keyboard.press("Tab");
      if (!await readable(submit)) clipped.push(`${locale} ${state}: ${await submit.textContent()}`);
    };
    for (const i of [0, 1, 2]) await fields.nth(i).fill("999");
    await fields.nth(2).focus();
    await check("three of several differ");
    for (let i = 3; i < await fields.count(); i++) await fields.nth(i).fill("999");
    await fields.last().focus();
    await check("all differ");
  }
  expect(clipped).toEqual([]);
});

/** Everything the sheet says, seen or read aloud. */
const said = (sheet: Locator) => sheet.evaluate((node) =>
  [node.textContent, ...[...node.querySelectorAll("[aria-label]")].map((part) => part.getAttribute("aria-label"))].join(" "));
/** The 22 on hand, or anything that says whether a count differs from it. */
const SYSTEM_NUMBER = /22|→|Matches|differ|[−+]\d|Set |Confirm/;

test("a line held by a blind round never shows its number, whenever the lookup answers", async ({ page }) => {
  test.setTimeout(60_000);
  const server = database(page);
  for (const arrival of ["before typing", "while in the box", "after typing"] as const) {
    await page.unroute("**/__checkout-fixture");
    const lookup = await holdLookup(page);
    await open(page, "/admin/stock/balances");
    await rowAction(page.locator("tbody tr").filter({ hasText: "Coconut water" }), "Count");
    const sheet = page.getByRole("dialog", { name: /^Count stock/ });
    const field = sheet.locator("[id^=count-qty-]");
    const post = sheet.locator('button[type="submit"]');
    const hidden = async () => expect(await said(sheet), arrival).not.toMatch(SYSTEM_NUMBER);
    await expect(field).toBeFocused();
    await server.holdInRound(await fieldIds(field), { blind: true });
    const answer = async () => {
      lookup.answer();
      await expect(sheet.getByRole("status").filter({ hasText: "count them there" })).toBeVisible();
    };
    if (arrival === "before typing") await answer();
    await page.keyboard.type("5");
    if (arrival === "while in the box") {
      await hidden();
      await expect(post).toBeDisabled();
      await answer();
    }
    if (arrival === "after typing") {
      // With the hiding switched off and the box left, there is still nothing until it is known.
      await sheet.getByRole("button", { name: "Blind count" }).tap();
      await hidden();
      await answer();
    }
    // Leaving the box is what shows a blind count its number.
    await field.focus();
    await page.keyboard.press("Tab");
    await expect(field).not.toBeFocused();
    await hidden();
    await expect(field).toHaveValue("5");
    await expect(post).toHaveText("Post count");
    await page.waitForTimeout(600);
    await post.tap();
    await expect(sheet.getByRole("alert").filter({ hasText: "Coconut water" })).toContainText("count them there");
    await hidden();
  }
});

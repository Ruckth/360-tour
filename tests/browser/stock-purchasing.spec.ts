import { expect, test, type Locator, type Page } from "@playwright/test";
import { readFileSync } from "node:fs";
import { createTranslator } from "use-intl";
import { locales } from "../../src/i18n/routing";
import type { StockPerson } from "../support/stock-people";
import { readingTheSheet } from "./helpers/opened-sheet";

/*
 * Stock › Purchasing on a phone, by taps: each job starts at its list row and ends on the button that names the change,
 * on the app's own server functions (stock-fixture.tsx).
 */
test.use({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true });

type StockWindow = { stockFixture: { as: (person: StockPerson, href?: string) => void } };
const HUB = "/admin/stock/purchasing";

test.setTimeout(120_000);
const errors: string[] = [];
test.beforeEach(({ page }) => {
  errors.length = 0;
  page.on("pageerror", (error) => errors.push(error.message));
  page.on("console", (message) => { if (message.type() === "error") errors.push(message.text()); });
});
test.afterEach(() => { expect(errors).toEqual([]); });

async function open(page: Page, path: string, as: StockPerson) {
  await page.goto(`/tests/browser/stock.html?${new URLSearchParams({ path, as })}`);
  // The first page of a run also waits for the dev server to build the fixture.
  await page.locator(`[data-signed-in=${as}]`).waitFor({ timeout: 90_000 });
}
async function switchTo(page: Page, person: StockPerson, href: string) {
  await page.evaluate(([person, href]) => (window as unknown as StockWindow).stockFixture.as(person, href), [person, href] as const);
  await expect(page.locator(`[data-signed-in=${person}]`)).toBeVisible();
}
const main = (page: Page) => page.locator("main");
/** Every page part keeps its own live region, so the toast is found by its words. */
const expectToast = (page: Page, text: string | RegExp) => expect(page.getByTestId("toast").filter({ hasText: text })).toBeVisible();
const shot = async (page: Page, name: string) => {
  if (process.env.CAPTURE_SCREENSHOTS) await page.screenshot({ path: `${process.env.CAPTURE_SCREENSHOTS}/${name}.png` });
};
const sidewaysScroll = (page: Page) => page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);

/** The sheet's last button: its words fit inside it, it is tall enough to tap, and the sheet has no sideways scroll. */
async function lastButton(page: Page, name: string | RegExp) {
  const button = page.getByRole("dialog").getByRole("button", { name, exact: true });
  await expect(button).toBeVisible();
  const fit = await button.evaluate((el) => {
    const box = el.getBoundingClientRect();
    return { spill: el.scrollWidth - el.clientWidth, height: box.height, inside: box.left >= 0 && box.right <= innerWidth };
  });
  expect(fit).toEqual({ spill: 0, height: expect.any(Number), inside: true });
  expect(fit.height).toBeGreaterThanOrEqual(44);
  await readingTheSheet(button);
  return button;
}
/** On hand of an item, from its Balances row. */
async function expectOnHand(page: Page, search: string, sku: string, onHand: string) {
  await switchTo(page, "lead", "/admin/stock/balances");
  await page.getByLabel("Search catalog by name or SKU").fill(search);
  await expect(page.getByRole("row").filter({ hasText: sku })).toContainText(onHand);
}

test("receive: the row's button opens what is due, and one more tap puts 48 units into stock", async ({ page }) => {
  await open(page, `${HUB}?tab=orders&orderFilter=due`, "receiver");
  const row = page.getByRole("row").filter({ hasText: "Andaman Linen Supply" });
  await expect(row).toHaveCount(1);
  expect(await sidewaysScroll(page)).toBe(0);
  await shot(page, "receive-1-list");
  await row.getByRole("button", { name: /^Receive PO-/ }).tap();
  const receive = await lastButton(page, "Receive 48 units");
  await shot(page, "receive-2-sheet");
  await receive.tap();
  await expectToast(page, "48 units received on PO-");
  await expect(page.getByRole("dialog")).toHaveCount(0);
  await expect(row).toHaveCount(0);
  await shot(page, "receive-3-done");
  await expectOnHand(page, "bath towel", "LIN-TWB-WHI", "108 piece");
});

test("receive: a short delivery is changed on the line, and the button follows", async ({ page }) => {
  await open(page, `${HUB}?tab=orders&orderFilter=due`, "receiver");
  await page.getByRole("row").filter({ hasText: "Andaman Linen Supply" }).getByRole("button", { name: /^Receive PO-/ }).tap();
  const [bath, hand] = [page.getByLabel("Accepted now").first(), page.getByLabel("Accepted now").last()];
  await expect(bath).toHaveValue("24");
  await bath.fill("20");
  await lastButton(page, "Receive 44 units");
  await page.getByRole("button", { name: "Clear all" }).tap();
  await expect(hand).toHaveValue("");
  await lastButton(page, "Post receipt");
});

test("receive: with no answer, Clear all sends nothing, and a button says it sends the delivery again", async ({ page }) => {
  await open(page, `${HUB}?tab=orders&orderFilter=due`, "receiver");
  await page.getByRole("row").filter({ hasText: "Andaman Linen Supply" }).getByRole("button", { name: /^Receive PO-/ }).tap();
  const receive = await lastButton(page, "Receive 48 units");
  // The request never reaches the server.
  let sends = 0;
  await page.route("**/__checkout-fixture", async (route) => {
    if (!route.request().postData()?.includes("receivePurchaseOrder")) return route.continue();
    sends += 1;
    await route.abort();
  });
  await receive.tap();
  await expect(page.getByRole("dialog").getByRole("alert").filter({ hasText: "No answer came back" })).toBeVisible();
  await page.getByRole("button", { name: "Clear all" }).tap();
  const again = await lastButton(page, "Send the same delivery again: 48 units");
  await expect(again).toBeFocused();
  await expect(page.getByLabel("Accepted now").first()).toHaveValue("24");
  expect(sends).toBe(1);
  expect(await sidewaysScroll(page)).toBe(0);
  await shot(page, "receive-unanswered");
  await page.unroute("**/__checkout-fixture");
  await again.tap();
  await expectToast(page, "48 units received on PO-");
  await expectOnHand(page, "bath towel", "LIN-TWB-WHI", "108 piece");
  // The cut-off request is the one thing the browser reports.
  expect(errors.filter((message) => !message.includes("ERR_FAILED"))).toEqual([]);
  errors.length = 0;
});

test("approve: someone else's request from its row", async ({ page }) => {
  await open(page, `${HUB}?tab=requests&requestFilter=awaiting_approval`, "approver");
  await shot(page, "approve-1-list");
  await page.getByRole("button", { name: /^Approve PR-/ }).tap();
  await expect(page.getByRole("dialog")).toContainText("Requested by");
  const approve = await lastButton(page, "Approve request");
  await shot(page, "approve-2-sheet");
  await approve.tap();
  await expectToast(page, /PR-\S+ approved\./);
  await expect(page.getByRole("button", { name: /^Approve PR-/ })).toHaveCount(0);
});

test("create and issue: the last supplier is there, the last price is one tap, one button issues", async ({ page }) => {
  await open(page, `${HUB}?tab=requests&requestFilter=approved`, "buyer");
  await shot(page, "order-1-list");
  await page.getByRole("button", { name: /^Create order from PR-/ }).tap();
  const sheet = page.getByRole("dialog");
  await expect(sheet).toContainText("Samui Fruit & Nut");
  await expect(sheet.getByLabel(/^Unit cost|^Price per/)).toHaveValue("");
  await shot(page, "order-2-sheet");
  await sheet.getByRole("button", { name: "Last price ฿45", exact: true }).tap();
  await expect(sheet.getByLabel(/^Unit cost|^Price per/)).toHaveValue("45");
  await shot(page, "order-3-price");
  await (await lastButton(page, "Issue order")).tap();
  await expect(page).toHaveURL(/orders/);
  await expect(main(page).getByText("Ordered", { exact: true }).first()).toBeVisible();
  await shot(page, "order-4-issued");
  // Nothing is left to order: the request leaves the list, so it can't be ordered twice.
  await switchTo(page, "buyer", `${HUB}?tab=requests&requestFilter=approved`);
  await expect(main(page).getByText("No purchase requests match this view.")).toBeVisible();
});

test("held: units the order still needs, then units beyond a closed order", async ({ page }) => {
  await open(page, `${HUB}?tab=holds&holdStatus=open`, "buyer");
  await shot(page, "held-1-list");
  // On a phone the goods keep the row's full width, with their buttons below them.
  for (const [name, action] of [["Straw sun hat", /^Create linked order$/], ["foot soak", /^Accept .*[Ff]oot soak/]] as const) {
    const row = page.getByRole("listitem").filter({ has: page.getByRole("button", { name: action }) }).last();
    const text = await row.getByText("6 held", { exact: false }).last().evaluate((el) => el.closest("div")!.getBoundingClientRect().toJSON() as DOMRect);
    const button = (await row.getByRole("button", { name: action }).boundingBox())!;
    expect(text.width, name).toBeGreaterThan(280);
    expect(button.y, name).toBeGreaterThanOrEqual(text.bottom);
  }
  await page.getByRole("button", { name: /^Accept .*[Ff]oot soak/ }).tap();
  await (await lastButton(page, "Accept 6 units")).tap();
  await expectToast(page, "6 units accepted into stock on GR-");
  // The hats' order is closed and this buyer doesn't receive: they order, and a receiver accepts.
  await expect(page.getByRole("button", { name: /^Accept extra .*hat/i })).toHaveCount(0);
  await expect(page.getByRole("button", { name: "Create linked order", exact: true })).toBeVisible();
  await shot(page, "held-2-buyer-only");
  // Someone who buys and receives does it in one step.
  await switchTo(page, "owner", `${HUB}?tab=holds&holdStatus=open`);
  await page.getByRole("button", { name: /^Accept extra .*hat/i }).tap();
  const accept = await lastButton(page, "Create order and accept 6");
  await shot(page, "held-2-closed-order");
  await accept.tap();
  await expectToast(page, "6 units accepted into stock on GR-");
  await expect(main(page).getByText(/No unresolved held goods/)).toBeVisible();
});

test("held extra: units beyond an open order are added to it and accepted in one tap", async ({ page }) => {
  // The driver brought all the bath towels and six more, and the hand towels come later.
  await open(page, `${HUB}?tab=orders&orderFilter=due`, "receiver");
  await page.getByRole("row").filter({ hasText: "Andaman Linen Supply" }).getByRole("button", { name: /^Receive PO-/ }).tap();
  const sheet = page.getByRole("dialog");
  await sheet.getByLabel("Accepted now").last().fill("");
  await sheet.getByRole("button", { name: /held/i }).last().tap();
  const picker = page.getByRole("dialog").last();
  await picker.getByLabel("Search items by name or SKU").fill("bath towel");
  await picker.getByRole("button", { name: /^Bath towel/ }).tap();
  // The tap that closes the picker must not also count as a tap outside the sheet.
  await expect(page.getByText("Discard unsaved changes?")).toHaveCount(0);
  await sheet.locator('[id^="held-qty-"]').fill("6");
  await sheet.locator('[id^="held-reason-"]').fill("Six more than ordered");
  const receive = await lastButton(page, "Receive 24 units");
  await expect(sheet).toContainText("6 units held for the buyer");
  await shot(page, "receive-4-with-held");
  await receive.tap();
  await expectToast(page, "24 units received");

  await switchTo(page, "buyer", `${HUB}?tab=holds&holdStatus=open`);
  await page.getByRole("button", { name: /^Accept extra Bath towel/ }).tap();
  const accept = await lastButton(page, "Add to order and accept 6");
  await shot(page, "held-3-open-order");
  await accept.tap();
  await expectToast(page, "6 units accepted into stock on GR-");
  await expect(page.getByRole("button", { name: /^Accept extra Bath towel/ })).toHaveCount(0);
  await expectOnHand(page, "bath towel", "LIN-TWB-WHI", "114 piece");
});

test("request: an item is picked by taps, every button name fits in every language, and the last one submits", async ({ page }) => {
  await open(page, `${HUB}?tab=requests&requestFilter=mine`, "requester");
  await page.getByRole("button", { name: "Request stock", exact: true }).tap();
  const sheet = page.getByRole("dialog");
  await sheet.getByRole("button", { name: "Add item", exact: true }).tap();
  await page.getByLabel("Search items by name or SKU").fill("bath towel");
  await page.getByRole("dialog").getByRole("button", { name: /^Bath towel/ }).tap();
  await page.getByRole("button", { name: "Add 1 item" }).tap();
  await expect(sheet).toContainText("LIN-TWB-WHI");
  await sheet.locator('input[id^="pr-line-qty-"]').fill("12");
  const words = locales.map((locale) => {
    const { submit, saveDraft } = (JSON.parse(readFileSync(`messages/commerce/${locale}.json`, "utf8")) as typeof import("../../messages/commerce/en.json")).Commerce.stock.purchasing.request;
    return { locale, "Submit request": submit, "Save draft": saveDraft };
  });
  const submit = await lastButton(page, "Submit request");
  // Only the text changes, and it goes back before the tap.
  const clipped = await sheet.locator("form").evaluate((form, words) => {
    const found: string[] = [];
    for (const name of ["Submit request", "Save draft"] as const) {
      const button = [...form.querySelectorAll("button")].find((el) => el.textContent === name)!;
      const text = [...button.childNodes].find((node) => node.nodeType === Node.TEXT_NODE) as Text;
      for (const each of words) {
        text.data = each[name];
        const box = button.getBoundingClientRect(), range = document.createRange();
        range.selectNodeContents(button);
        const letters = range.getBoundingClientRect();
        if (letters.left < box.left + 8 || letters.right > box.right - 8 || box.left < 0 || box.right > innerWidth || box.height < 44) found.push(`${each.locale}: ${each[name]}`);
      }
      text.data = name;
    }
    return found;
  }, words);
  expect(clipped).toEqual([]);
  await shot(page, "request-1-sheet");
  await submit.tap();
  await expect(page).toHaveURL(/purchasing%2Frequests%2F|purchasing\/requests\//);
  await expect(main(page).getByText("Awaiting approval").first()).toBeVisible();
});

test("the last button's words fit on a phone in every language", async ({ page }) => {
  const labels = locales.flatMap((locale) => {
    const messages = JSON.parse(readFileSync(`messages/commerce/${locale}.json`, "utf8")) as Record<string, unknown>;
    const t = createTranslator({ locale, messages, namespace: "Commerce.stock" as never }) as unknown as (key: string, values?: object) => string;
    const units = t("words.unit", { count: 1248 });
    return [
      t("purchasing.receive.submit", { quantity: `1,248 ${units}` }), t("purchasing.receive.submitNone"), t("purchasing.request.submit"), t("purchasing.order.issue"),
      t("purchasing.order.sendForApproval"), t("purchasing.held.submit", { quantity: `1,248 ${units}` }), t("purchasing.held.addAndAccept", { quantity: "1,248" }), t("purchasing.held.createAndAccept", { quantity: "1,248" }),
    ].map((label) => `${locale}: ${label}`);
  });
  await open(page, `${HUB}?tab=requests&requestFilter=approved`, "buyer");
  await page.getByRole("button", { name: /^Create order from PR-/ }).tap();
  const button = await lastButton(page, "Issue order");
  // The widest footer: a draft button and Cancel share it.
  const squeezed = await button.evaluate((el, labels) => labels.filter((label) => {
    el.textContent = label.slice(label.indexOf(": ") + 2);
    const box = el.getBoundingClientRect(), footer = el.closest("form")!.lastElementChild!;
    return el.scrollWidth > el.clientWidth || el.scrollHeight > el.clientHeight || box.right > innerWidth || box.height < 44 || footer.scrollWidth > footer.clientWidth;
  }), labels);
  expect(squeezed).toEqual([]);
});

for (const [width, height] of [[390, 844], [680, 1000], [768, 1024], [784, 1024], [820, 1180], [880, 1180], [1280, 800]]) {
  test(`order and request rows with their buttons don't scroll sideways at ${width}px`, async ({ page }) => {
    await page.setViewportSize({ width, height });
    await open(page, `${HUB}?tab=orders&orderFilter=open`, "owner");
    const orders = page.getByRole("region", { name: "Purchase orders" });
    await expect(orders.getByRole("button", { name: /^Receive PO-/ }).first()).toBeVisible();
    await shot(page, `orders-${width}`);
    // The widest row there is: a partly received order with a one-word supplier and seven-digit amounts.
    await expect(orders.getByRole("row").filter({ hasText: "Partially received" }).first()).toBeVisible();
    await orders.evaluate((el) => {
      const row = [...el.querySelectorAll("tbody tr")].find((item) => item.textContent?.includes("Partially received"))!;
      row.querySelector("[data-label=Supplier]")!.textContent = "Kohsamuiwholesalespasuppliescooperative";
      for (const amount of row.querySelectorAll("[data-label=Total] .whitespace-nowrap")) amount.textContent = "฿1,234,567.89";
    });
    await expect.poll(() => orders.evaluate((el) => el.scrollWidth - el.clientWidth)).toBeLessThanOrEqual(1);
    await switchTo(page, "owner", `${HUB}?tab=requests&requestFilter=all`);
    const requests = page.getByRole("region", { name: "Purchase requests" });
    await expect(requests.getByRole("button", { name: /^(Approve|Create order from) PR-/ }).first()).toBeVisible();
    await shot(page, `requests-${width}`);
    await expect.poll(() => requests.evaluate((el) => el.scrollWidth - el.clientWidth)).toBeLessThanOrEqual(1);
    expect(await sidewaysScroll(page)).toBe(0);
  });
}

test("a tap the busy page gets to late is judged by when it was made", async ({ page }) => {
  await open(page, `${HUB}?tab=orders&orderFilter=due`, "receiver");
  await page.addStyleTag({ content: "*, *::before, *::after { animation: none !important; transition: none !important }" });
  await page.getByRole("row").filter({ hasText: "Andaman Linen Supply" }).getByRole("button", { name: /^Receive PO-/ }).tap();
  const button = page.getByRole("dialog").getByRole("button", { name: "Receive 48 units", exact: true });
  const box = (await button.boundingBox())!;
  await page.waitForTimeout(100);
  // Both go straight to the browser: a Playwright action would wait for the stopped page. The page stops for longer than
  // the guard, and the touch is made while it is stopped, stamped with its own time as a screen stamps a finger's.
  const browser = await page.context().newCDPSession(page);
  const touch = (type: "touchStart" | "touchEnd", at: number) => browser.send("Input.dispatchTouchEvent", {
    type, timestamp: at / 1_000, touchPoints: type === "touchEnd" ? [] : [{ x: box.x + box.width / 2, y: box.y + box.height / 2 }],
  });
  // On the page's own clock (the fixture sets Date): when the touch was made and when the page was free again.
  type Stamps = { touchedAt: number; freeAt: number };
  await page.evaluate(() => window.addEventListener("pointerdown", (event) => { (window as unknown as Stamps).touchedAt ??= event.timeStamp; }, true));
  await browser.send("Runtime.evaluate", {
    expression: "setTimeout(() => { const until = performance.now() + 1500; while (performance.now() < until); window.freeAt = performance.now(); }, 20)",
  });
  await new Promise((done) => setTimeout(done, 100));
  const tappedAt = Date.now();
  await Promise.all([touch("touchStart", tappedAt), touch("touchEnd", tappedAt + 30)]);
  expect(await page.evaluate(() => (window as unknown as Stamps).freeAt - (window as unknown as Stamps).touchedAt)).toBeGreaterThan(1_000);
  await readingTheSheet(button);
  const said = page.getByTestId("toast").filter({ hasText: "48 units received on PO-" });
  await expect(said).toHaveCount(0);
  await button.tap();
  await expect(said).toHaveCount(1);
  await expectOnHand(page, "bath towel", "LIN-TWB-WHI", "108 piece");
});

for (const [size, width, height, touch] of [["desktop", 1280, 800, false], ["tablet", 820, 1180, true]] as const) {
  test.describe(`a double tap on a row's button at ${size} size`, () => {
    test.use({ viewport: { width, height }, hasTouch: touch, isMobile: touch });

    const press = (button: Locator) => touch ? button.tap() : button.click();
    /**
     * The second tap lands on the sheet's own button, which is where it falls for a row near the bottom right. Nothing
     * posts and the sheet stays; a later single tap posts.
     */
    async function doubleTap(page: Page, row: Locator, submit: string, toast: string | RegExp) {
      // The sheet is where it will be as soon as it opens, so the second tap really is that quick.
      await page.addStyleTag({ content: "*, *::before, *::after { animation: none !important; transition: none !important }" });
      const said = page.getByTestId("toast").filter({ hasText: toast });
      await press(row);
      const button = page.getByRole("dialog").getByRole("button", { name: submit, exact: true });
      await press(button);
      await readingTheSheet(button);
      await expect(said).toHaveCount(0);
      await press(button);
      await expect(said).toHaveCount(1);
      await expect(page.getByRole("dialog")).toHaveCount(0);
    }

    test("receives the delivery once", async ({ page }) => {
      await open(page, `${HUB}?tab=orders&orderFilter=due`, "receiver");
      const row = page.getByRole("row").filter({ hasText: "Andaman Linen Supply" });
      await doubleTap(page, row.getByRole("button", { name: /^Receive PO-/ }), "Receive 48 units", "48 units received on PO-");
      await expectOnHand(page, "bath towel", "LIN-TWB-WHI", "108 piece");
    });

    test("approves the request once", async ({ page }) => {
      await open(page, `${HUB}?tab=requests&requestFilter=awaiting_approval`, "approver");
      await doubleTap(page, page.getByRole("button", { name: /^Approve PR-/ }), "Approve request", /PR-\S+ approved\./);
    });

    test("accepts held goods once, on their order and beyond it", async ({ page }) => {
      await open(page, `${HUB}?tab=holds&holdStatus=open`, "owner");
      await doubleTap(page, page.getByRole("button", { name: /^Accept .*[Ff]oot soak/ }), "Accept 6 units", "6 units accepted into stock on GR-");
      await switchTo(page, "owner", `${HUB}?tab=holds&holdStatus=open`);
      await doubleTap(page, page.getByRole("button", { name: /^Accept extra .*hat/i }), "Create order and accept 6", "6 units accepted into stock on GR-");
    });
  });
}

test("an expiry date years away: the receive sheet's calendar has a year list", async ({ page }) => {
  await open(page, `${HUB}?tab=orders`, "receiver");
  // On a phone the button reads "Receive".
  await main(page).getByRole("button", { name: "Receive", exact: true }).tap();
  await page.getByRole("dialog").getByText("Receive without PO", { exact: true }).tap();
  await page.getByRole("button", { name: "Add delivered item", exact: true }).tap();
  await page.getByRole("dialog").getByRole("button", { name: /^Jasmine body lotion/ }).tap();
  await page.getByRole("button", { name: "Add 1 item" }).tap();
  await page.getByLabel("Lot expiry date (required)").tap();
  await expect(page.getByRole("combobox", { name: "year" })).toBeVisible();
  expect(await sidewaysScroll(page)).toBe(0);
});

/** Adds a supplier from the picker inside an open sheet, by the button or by Enter in the name. */
async function addSupplierInSheet(page: Page, picker: string | RegExp, name: string, by: "button" | "Enter") {
  await page.getByRole("dialog").getByRole("button", { name: picker }).tap();
  const dialog = page.getByRole("dialog", { name: "Choose supplier" });
  await dialog.getByLabel("Search suppliers").fill(name);
  // The dialog grows and shrinks while the list loads, which moves New: tap it once the search has answered.
  await expect(dialog.getByText(`No active suppliers match “${name}”.`)).toBeVisible();
  await dialog.getByRole("button", { name: "New", exact: true }).tap();
  const add = page.getByRole("dialog", { name: "Add supplier" });
  await expect(add.getByLabel("Supplier name")).toHaveValue(name);
  if (by === "Enter") await add.getByLabel("Supplier name").press("Enter");
  else await add.getByRole("button", { name: "Save & select" }).tap();
  await expect(add).toHaveCount(0);
}

for (const by of ["button", "Enter"] as const) {
  test(`a supplier added while receiving is chosen, and nothing is received yet (${by})`, async ({ page }) => {
    await open(page, `${HUB}?tab=orders`, "owner");
    await main(page).getByRole("button", { name: "Receive", exact: true }).tap();
    const sheet = page.getByRole("dialog");
    await sheet.getByText("Receive without PO", { exact: true }).tap();
    await page.getByRole("button", { name: "Add delivered item", exact: true }).tap();
    await sheet.getByLabel(/^Search/).last().fill("straw sun hat");
    await sheet.getByRole("button", { name: /^Straw sun hat/ }).first().tap();
    await page.getByRole("button", { name: "Add 1 item" }).tap();
    await sheet.getByLabel(/^Quantity|^Accepted|^Received/).first().fill("5");
    await sheet.getByRole("textbox", { name: "Reason for receiving without PO" }).fill("Bought at the market");
    await lastButton(page, /^Receive 5 /);
    await addSupplierInSheet(page, /supplier…$/, `Market stall ${by}`, by);
    await expect(sheet.getByRole("button", { name: `Market stall ${by}` })).toBeVisible();
    await (await lastButton(page, /^Receive 5 /)).tap();
    // A receipt without an order opens its own page.
    await expect(main(page).getByText(new RegExp(`^Market stall ${by} · Posted by`))).toBeVisible();
    await expect(main(page).getByRole("row").filter({ hasText: "Straw sun hat" })).toContainText("5 piece");
  });
}

test("a supplier added while ordering is chosen, and the order isn't issued yet", async ({ page }) => {
  await open(page, `${HUB}?tab=requests&requestFilter=approved`, "buyer");
  await page.getByRole("button", { name: /^Create order from PR-/ }).tap();
  const sheet = page.getByRole("dialog");
  await sheet.getByRole("button", { name: "Last price ฿45", exact: true }).tap();
  await lastButton(page, "Issue order");
  await addSupplierInSheet(page, "Samui Fruit & Nut", "Lamai Orchard", "button");
  await expect(sheet.getByRole("button", { name: "Lamai Orchard", exact: true })).toBeVisible();
  await (await lastButton(page, "Issue order")).tap();
  await expect(page).toHaveURL(/orders/);
  await expect(main(page).getByText("Lamai Orchard").first()).toBeVisible();
});

test("each list's item filter opens its picker, which is loaded on the tap", async ({ page }) => {
  for (const [query, title] of [["tab=requests&requestFilter=item", "Filter requests by item"], ["tab=orders&orderFilter=item", "Filter orders by item"]] as const) {
    await open(page, `${HUB}?${query}`, "buyer");
    await main(page).getByRole("button", { name: "Pick item…" }).tap();
    const picker = page.getByRole("dialog", { name: title });
    await expect(picker.getByRole("textbox").or(picker.getByRole("searchbox")).first()).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(picker).toHaveCount(0);
    await expect(main(page).getByRole("button", { name: "Pick item…" })).toBeVisible();
  }
});

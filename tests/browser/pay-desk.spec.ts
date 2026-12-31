import { expect, test, type Locator, type Page } from "@playwright/test";
import { Taps } from "./helpers/desk-taps";

/*
 * W2A·L3 · Pay desk in a real browser on the fixture database, wired as the live checkout is.
 * Journeys count taps from the order (v27 "Thirteen desk journeys": a tap that opens or focuses
 * counts; the card terminal doesn't). On a phone the order is a sheet, one more tap.
 * CAPTURE_SCREENSHOTS=1 saves evidence in test-results/pay-desk/ at 390, 820 (keyboard open), 1180 and 1440.
 */

const WIDTHS = {
  phone: { width: 390, height: 844 },
  portraitKeyboard: { width: 820, height: 700 },
  landscape: { width: 1180, height: 820 },
  desktop: { width: 1440, height: 900 },
} as const;
type Width = keyof typeof WIDTHS;
const NOW = new Date("2026-11-19T14:00:00+07:00");

async function open(page: Page, width: Width, query: string) {
  await page.clock.setFixedTime(NOW);
  await page.setViewportSize(WIDTHS[width]);
  await page.goto(`/tests/browser/pay-desk.html?${query}`);
  await page.locator("[data-fixture-ready]").waitFor();
}

/** The order stands beside the catalog from 1024 px, and from 768 px on a screen tall enough; else it is a sheet. */
const beside = ({ width, height }: { width: number; height: number }) => width >= 1024 || (width >= 768 && height >= 512);

/** The order: beside the catalog, else the sheet (one tap). */
async function order(page: Page, taps: Taps) {
  if (beside(page.viewportSize()!)) return page.getByRole("complementary", { name: "Order", exact: true });
  await taps.tap(page.getByRole("button", { name: /open the order/ }), "open order");
  return page.getByRole("dialog");
}

/** The panel's two calls: start and arm, then record the last part and settle. */
const START_ARM = "pos/commands/oneCallPayment:startAndArm", RECORD_SETTLE = "pos/commands/oneCallPayment:recordAndSettle";
const CAPTURE_SHOTS = process.env.CAPTURE_SCREENSHOTS === "1";

async function shot(page: Page, name: string) {
  if (CAPTURE_SHOTS) await page.screenshot({ path: `test-results/pay-desk/${name}-${page.viewportSize()!.width}.png` });
}

async function targets(scope: Locator) {
  const small = await scope.locator("button:visible, input:visible").evaluateAll((els) => els
    .map((el) => ({ label: el.getAttribute("aria-label") ?? el.textContent?.trim() ?? el.id, ...el.getBoundingClientRect().toJSON() }))
    .filter((box) => box.width > 0 && (box.height < 44 || box.width < 44)).map((box) => `${box.label} ${Math.round(box.width)}×${Math.round(box.height)}`));
  return small;
}

async function inView(page: Page, target: Locator) {
  const box = (await target.boundingBox())!;
  const { height, width } = page.viewportSize()!;
  return box.y >= 0 && box.y + box.height <= height + 1 && box.x >= 0 && box.x + box.width <= width + 1;
}

const payments = (page: Page) => page.evaluate(() => (window as unknown as { payDesk: { fixtureRows(t: string): Promise<{ method: string; amount: number }[]> } }).payDesk.fixtureRows("orderPayments"));

for (const width of Object.keys(WIDTHS) as Width[]) test.describe(width, () => {
  // Phones and iPads are touch screens (every control ≥ 44 × 44 px); the desktop uses a mouse.
  const touch = width !== "desktop";
  test.use({ hasTouch: touch, isMobile: touch });
  test(`Card in two taps from the order, at ${width}`, async ({ page }) => {
    await open(page, width, "");
    const taps = new Taps(page);
    const panel = await order(page, taps);
    await taps.tap(panel.getByRole("button", { name: "Card", exact: true }), "Card");
    await expect(panel.getByText("Charge ฿1,200 on the terminal")).toBeVisible();
    const confirm = panel.getByRole("button", { name: "Confirm ฿1,200" });
    await expect(confirm).toBeFocused();
    expect(await inView(page, confirm)).toBe(true);
    expect((await confirm.boundingBox())!.height).toBeGreaterThanOrEqual(56);
    if (touch) expect(await targets(panel.getByTestId("pay-panel"))).toEqual([]);
    await shot(page, "card-instruction");
    await taps.tap(confirm, "Confirm ฿1,200");
    await expect(page.getByTestId("receipt-screen")).toBeVisible();
    const tapped = taps.summary();
    console.log(`card ${width}: ${JSON.stringify(tapped.log)}`);
    expect(tapped.log).toEqual([...(beside(WIDTHS[width]) ? [] : ["tap open order"]), "tap Card", "tap Confirm ฿1,200"]);
    expect(await payments(page)).toMatchObject([{ method: "card", amount: 120000 }]);
  });

  test(`cash received keeps Confirm above the keyboard, at ${width}`, async ({ page }) => {
    await open(page, width, "");
    const taps = new Taps(page);
    const panel = await order(page, taps);
    await taps.tap(panel.getByRole("button", { name: /^Cash/ }).first(), "Cash");
    await expect(panel.getByText("Collect ฿1,200 cash")).toBeVisible();
    await taps.type(panel.getByLabel("Cash received"), "1500", "cash received");
    await expect(panel.getByTestId("cash-change")).toHaveText("฿300");
    const confirm = panel.getByRole("button", { name: "Confirm · ฿1,200 cash received" });
    expect(await inView(page, confirm)).toBe(true);
    expect((await confirm.boundingBox())!.height).toBeGreaterThanOrEqual(56);
    await shot(page, "cash-keyboard");
    await taps.tap(confirm, "Confirm cash");
    await expect(page.getByTestId("receipt-screen")).toBeVisible();
    console.log(`cash ${width}: ${JSON.stringify(taps.summary().log)}`);
  });
});

for (const width of ["phone", "desktop"] as const) test(`a barcode scanned into Cash received never becomes the amount, at ${width}`, async ({ page }) => {
  // On the real clock: what tells a scanner from a person is the time between keys.
  await page.setViewportSize(WIDTHS[width]);
  await page.goto("/tests/browser/pay-desk.html");
  await page.locator("[data-fixture-ready]").waitFor();
  const taps = new Taps(page);
  const panel = await order(page, taps);
  await taps.tap(panel.getByRole("button", { name: /^Cash/ }).first(), "Cash");
  const cash = panel.getByLabel("Cash received");
  const ignored = panel.getByText("Barcode ignored. The amount has not changed.");
  await expect(cash).toHaveValue("1200");
  const scan = async (code: string) => { await cash.focus(); await page.keyboard.type(code, { delay: 8 }); await page.keyboard.press("Enter"); };
  await scan("8850123456789");
  await expect(ignored).toBeVisible();
  await expect(cash).toHaveValue("1200");
  await expect(panel.getByTestId("cash-change")).toHaveCount(0);
  // Typed by a person: the amount, as before, and the word goes. A practised hand on the number pad is quick.
  const clear = async () => { await page.keyboard.press("ControlOrMeta+a"); await page.keyboard.press("Backspace"); };
  await cash.focus();
  await clear();
  await page.keyboard.type("1800", { delay: 90 });
  await expect(cash).toHaveValue("1800");
  // A keypad with a 000 key sends three zeros at once.
  for (const end of ["Enter", null]) {
    await cash.focus();
    await clear();
    await page.keyboard.type("120", { delay: 120 });
    await page.keyboard.type("000", { delay: 2 });
    if (end) await page.keyboard.press(end);
    await page.waitForTimeout(1200);
    await expect(cash).toHaveValue("120000");
    await expect(ignored).toHaveCount(0);
  }
  await cash.focus();
  await clear();
  await page.keyboard.type("1500", { delay: 35 });
  await expect(cash).toHaveValue("1500");
  await expect(ignored).toHaveCount(0);
  await expect(panel.getByTestId("cash-change")).toHaveText("฿300");
  // A scan after it leaves what was typed. Within a second of quick typing the two would read as one code.
  await page.waitForTimeout(1000);
  await scan("8850123456789");
  await expect(ignored).toBeVisible();
  await expect(cash).toHaveValue("1500");
  await expect(page.getByTestId("receipt-screen")).toHaveCount(0);
  // Interrupted: the check asks for the same amount, and a scan can't change it there either.
  await page.reload();
  await page.locator("[data-fixture-ready]").waitFor();
  const again = await order(page, taps);
  const checked = again.getByTestId("check-previous").getByLabel("Cash received");
  await expect(checked).toHaveValue("1500");
  await checked.focus();
  await page.keyboard.type("8850123456789", { delay: 8 });
  await page.keyboard.press("Enter");
  await expect(again.getByText("Barcode ignored. The amount has not changed.")).toBeVisible();
  await expect(checked).toHaveValue("1500");
});

test("reload after the terminal approved shows Check previous payment, never a second charge", async ({ page }) => {
  await open(page, "landscape", "");
  const taps = new Taps(page);
  const panel = await order(page, taps);
  await taps.tap(panel.getByRole("button", { name: "Card", exact: true }), "Card");
  await expect(panel.getByText("Charge ฿1,200 on the terminal")).toBeVisible();
  // The guest taps the card; the iPad closes before staff confirm.
  await page.reload();
  await page.locator("[data-fixture-ready]").waitFor();
  const resumed = page.getByRole("complementary", { name: "Order", exact: true });
  await expect(resumed.getByTestId("check-previous")).toContainText(/Card ฿1,200 · \d\d:\d\d/);
  await expect(resumed.getByText("on the terminal")).toHaveCount(0);
  for (const w of ["landscape", "desktop", "phone", "portraitKeyboard"] as const) { await page.setViewportSize(WIDTHS[w]); if (WIDTHS[w].width >= 1024) await shot(page, "check-previous"); }
  await page.setViewportSize(WIDTHS.landscape);
  await taps.tap(resumed.getByRole("button", { name: "Taken", exact: true }), "Taken");
  await expect(page.getByTestId("receipt-screen")).toBeVisible();
  expect(await payments(page)).toHaveLength(1);
});

test("a lost answer after Confirm, then a reload, settles the same payment once", async ({ page }) => {
  await open(page, "landscape", "");
  const taps = new Taps(page);
  const panel = await order(page, taps);
  await taps.tap(panel.getByRole("button", { name: "Card", exact: true }), "Card");
  // The money is on record and nothing more: the call that also saves never arrives, and the part alone gets no answer back.
  await cutOff(page, RECORD_SETTLE);
  await page.evaluate(() => (window as unknown as { payDesk: { loseNextAnswer(name: string): void } }).payDesk.loseNextAnswer("pos/commands/recordPaymentLeg:recordPaymentLeg"));
  await taps.tap(panel.getByRole("button", { name: "Confirm ฿1,200" }), "Confirm");
  await expect(panel.getByTestId("pay-offline")).toContainText("No answer from the server");
  await page.reload();
  await page.locator("[data-fixture-ready]").waitFor();
  await expect(page.getByTestId("receipt-screen")).toBeVisible();
  expect(await payments(page)).toMatchObject([{ method: "card", amount: 120000 }]);
});

test("asking by PromptPay draws the QR for that amount and names who is paid", async ({ page }) => {
  await open(page, "phone", "qr");
  const taps = new Taps(page);
  const panel = await order(page, taps);
  await expect(panel.getByRole("img", { name: /PromptPay QR/ })).toHaveCount(0);
  await taps.tap(panel.getByRole("button", { name: "PromptPay", exact: true }), "PromptPay");
  await expect(panel.getByRole("img", { name: "PromptPay QR for ฿1,200" })).toBeVisible();
  await expect(panel.getByText("Cove Company Limited")).toBeVisible();
  await expect(panel.getByRole("button", { name: "Confirm ฿1,200" })).toBeInViewport();
  await shot(page, "promptpay-qr");
});

test("a sale saved without an answer opens its receipt by itself, once", async ({ page }) => {
  await open(page, "landscape", "");
  const taps = new Taps(page);
  const panel = await order(page, taps);
  await taps.tap(panel.getByRole("button", { name: "Card", exact: true }), "Card");
  await page.evaluate((name) => (window as unknown as { payDesk: { loseNextAnswer(name: string): void } }).payDesk.loseNextAnswer(name), RECORD_SETTLE);
  await taps.tap(panel.getByRole("button", { name: "Confirm ฿1,200" }), "Confirm");
  await expect(page.getByTestId("receipt-screen")).toBeVisible();
  expect(await payments(page)).toMatchObject([{ method: "card", amount: 120000 }]);
});

test("offline: the banner shows, nothing is lost, and Retry sends the same step", async ({ page, context }) => {
  await open(page, "landscape", "");
  const taps = new Taps(page);
  const panel = await order(page, taps);
  await taps.tap(panel.getByRole("button", { name: "PromptPay", exact: true }), "PromptPay");
  await expect(panel.getByText("Request ฿1,200 by PromptPay")).toBeVisible();
  await context.setOffline(true);
  await expect(panel.getByTestId("pay-offline")).toContainText("Offline");
  await taps.tap(panel.getByRole("button", { name: "Confirm ฿1,200" }), "Confirm");
  await expect(panel.getByTestId("pay-offline")).toContainText("Retry once the connection is back");
  await shot(page, "offline");
  await context.setOffline(false);
  await taps.tap(panel.getByRole("button", { name: "Retry" }), "Retry");
  await expect(page.getByTestId("receipt-screen")).toBeVisible();
  expect(await payments(page)).toHaveLength(1);
});

test("split payment across parts survives a reload, and the untouched rest changes method", async ({ page }) => {
  await open(page, "phone", "scenario=big");
  const taps = new Taps(page);
  let panel = await order(page, taps);
  await taps.tap(panel.getByRole("button", { name: "Split payment" }), "Split");
  await taps.tap(panel.getByLabel("Payment 1 method").getByText("Card", { exact: true }), "part 1 Card");
  await taps.tap(panel.getByLabel("Payment 2 method").getByText("Transfer", { exact: true }), "part 2 Transfer");
  await taps.type(panel.getByLabel("Payment 1 amount"), "3000", "part 1 amount");
  await taps.tap(panel.getByRole("button", { name: "Charge ฿3,000" }), "Charge ฿3,000");
  await taps.tap(panel.getByRole("button", { name: "Confirm ฿3,000" }), "Confirm ฿3,000");
  await expect(panel.getByText("Card ฿3,000 · taken")).toBeVisible();
  await page.reload();
  await page.locator("[data-fixture-ready]").waitFor();
  panel = await order(page, taps);
  await expect(panel.getByText("Card ฿3,000 · taken")).toBeVisible();
  await taps.tap(panel.getByLabel("Payment 2 method").getByText("PromptPay", { exact: true }), "part 2 PromptPay");
  await shot(page, "split-after-reload");
  await taps.tap(panel.getByRole("button", { name: "Charge ฿2,000" }), "Charge ฿2,000");
  await taps.tap(panel.getByRole("button", { name: "Confirm ฿2,000" }), "Confirm ฿2,000");
  await expect(page.getByTestId("receipt-screen")).toBeVisible();
  console.log(`split: ${JSON.stringify(taps.summary().log)}`);
  expect(await payments(page)).toMatchObject([{ method: "card", amount: 300000 }, { method: "promptpay", amount: 200000 }]);
});

test("÷3 fills equal parts, the last taking the satang, and is gone once a part is paid", async ({ page }) => {
  await open(page, "phone", "");
  const taps = new Taps(page);
  const panel = await order(page, taps);
  await taps.tap(panel.getByRole("button", { name: "Split payment" }), "Split");
  await panel.getByRole("button", { name: "Split into 3 equal parts" }).click();
  await expect(panel.getByLabel("Payment 1 amount")).toHaveValue("400");
  await expect(panel.getByLabel("Payment 2 amount")).toHaveValue("400");
  await expect(panel.getByLabel("Payment 3 amount", { exact: true })).toHaveText("400");
  await panel.getByRole("button", { name: "Split into 2 equal parts" }).click();
  await expect(panel.getByLabel("Payment 1 amount")).toHaveValue("600");
  await expect(panel.getByTestId("split-part")).toHaveCount(2);
  await shot(page, "equal-parts");
  await panel.getByRole("button", { name: "Collect ฿600" }).first().click();
  await panel.getByRole("button", { name: /^Confirm/ }).click();
  await expect(panel.getByTestId("split-part").first()).toHaveAttribute("data-state", "taken");
  await expect(panel.getByRole("button", { name: /equal parts/ })).toHaveCount(0);
});

test("Pay the room first splits the stay before any instruction, then charges the room", async ({ page }) => {
  await open(page, "landscape", "scenario=room");
  const taps = new Taps(page);
  const panel = await order(page, taps);
  await taps.tap(panel.getByRole("button", { name: "Card", exact: true }), "Card");
  // The stay's shop line is short: Warn asks the cashier to confirm it in the Products box first.
  await taps.tap(panel.getByRole("checkbox", { name: "Yes, 1 × Beach tote are here" }), "tick Beach tote");
  await taps.tap(panel.getByRole("button", { name: "Card", exact: true }), "Card");
  await expect(panel.getByText("This bill is too large to pay in one go")).toBeVisible();
  await expect(panel.getByText("on the terminal")).toHaveCount(0);
  await taps.tap(panel.getByRole("button", { name: "Pay the room first" }), "Pay the room first");
  await expect(panel.getByTestId("linked-shop")).toContainText("Shop & spa · ฿350");
  await expect(panel.getByText(/^Charge ฿[\d,]+ on the terminal$/)).toBeVisible();
  await shot(page, "room-first");
  await taps.tap(panel.getByRole("button", { name: /^Confirm ฿/ }), "Confirm");
  await expect(page.getByTestId("receipt-screen")).toBeVisible();
  console.log(`room first: ${JSON.stringify(taps.summary().log)}`);
  // The tick and the second Card tap come from the short tote in this scenario, not from the room split.
  expect(taps.summary().log).toEqual(["tap Card", "tap tick Beach tote", "tap Card", "tap Pay the room first", "tap Confirm"]);
});

test("another till's payment locks the order and shows who is taking it", async ({ page }) => {
  await open(page, "landscape", "role=cashier");
  const orderId = await page.evaluate(() => sessionStorage.getItem("pay-desk-fixture-order"));
  await page.evaluate(async (id) => {
    type Row = { revision: number; _id: string };
    const desk = (window as unknown as { payDesk: { runFixtureMutation(n: string, a: object): Promise<{ attempt: { attemptId: string } }>; fixtureRows(t: string): Promise<Row[]> } }).payDesk;
    const [row] = (await desk.fixtureRows("orders")).filter((o) => o._id === id);
    // The other till is another browser: its own device key, made a till by its own first visit.
    const deviceKey = "other-till-device-key-0001";
    const { tillId: till } = await desk.runFixtureMutation("commerce/tills:acknowledge", { deviceKey }) as unknown as { tillId: string };
    const own = { tillId: till, tabKey: "other-till-tab-key-000001", load: { tillId: till, deviceKey } };
    const started = await desk.runFixtureMutation("pos/commands/startPaymentAttempt:startPaymentAttempt", {
      orderId: id, ...own,
      clientKey: "other-till", expectedRevision: row.revision, expectedDue: 120000, businessDate: "2026-11-19", customers: [], vouchers: [], legs: [{ key: "card-1", method: "card", amount: 120000 }],
    });
    await desk.runFixtureMutation("pos/commands/armPaymentLeg:armPaymentLeg", { attemptId: started.attempt.attemptId, ownerRevision: 0, ...own, legKey: "card-1" });
  }, orderId);
  const panel = page.getByRole("complementary", { name: "Order", exact: true });
  await expect(panel.getByTestId("payment-elsewhere")).toContainText(/Payment in progress on Till \d+/);
  await expect(panel.getByRole("button", { name: "Card", exact: true })).toHaveCount(0);
  for (const w of Object.keys(WIDTHS) as Width[]) {
    await page.setViewportSize(WIDTHS[w]);
    if (!beside(WIDTHS[w])) { await page.getByRole("button", { name: /open the order/ }).click(); await expect(page.getByRole("dialog").getByTestId("payment-elsewhere")).toBeVisible(); }
    await shot(page, "elsewhere");
    if (!beside(WIDTHS[w])) await page.keyboard.press("Escape");
  }
});

/** Answers the page's requests to one function with no connection until released. */
async function cutOff(page: Page, ...names: string[]) {
  let off = true;
  await page.route("**/__checkout-fixture", (route) => off && names.some((name) => (route.request().postData() ?? "").includes(`"${name}"`)) ? route.abort() : route.continue());
  return () => { off = false; };
}
const tillId = (page: Page) => page.evaluate(() => localStorage.getItem("checkout.tillId"));

test("a device that couldn't become a till keeps the order and asks for a reload before payment", async ({ page }) => {
  const restore = await cutOff(page, "commerce/tills:acknowledge");
  await open(page, "landscape", "");
  const panel = page.getByRole("complementary", { name: "Order", exact: true });
  await expect(panel.getByTestId("till-reload")).toContainText("Reload this till to take payments again");
  await expect(panel.getByRole("button", { name: "Card", exact: true })).toHaveCount(0);
  await expect(panel.getByText("Thai tea set")).toBeVisible();
  await shot(page, "reload");
  restore();
  await panel.getByRole("button", { name: "Reload" }).click();
  await page.locator("[data-fixture-ready]").waitFor();
  const taps = new Taps(page);
  await taps.tap(page.getByRole("complementary", { name: "Order", exact: true }).getByRole("button", { name: "Card", exact: true }), "Card");
  await expect(page.getByText("Charge ฿1,200 on the terminal")).toBeVisible();
});

test("a till retired in Settings can't take payment, and a reload doesn't change that", async ({ page }) => {
  await open(page, "landscape", "");
  const panel = page.getByRole("complementary", { name: "Order", exact: true });
  await expect(panel.getByRole("button", { name: "Card", exact: true })).toBeEnabled();
  await page.evaluate(async (id) => (window as unknown as { payDesk: Desk }).payDesk.runFixtureMutation("commerce/tills:retire", { tillId: id!, reason: "Tablet replaced" }), await tillId(page));
  for (const step of ["at once", "after a reload"] as const) {
    if (step === "after a reload") { await page.reload(); await page.locator("[data-fixture-ready]").waitFor(); }
    await expect(panel.getByTestId("till-retired"), step).toBeVisible();
    await expect(panel.getByRole("button", { name: "Card", exact: true }), step).toHaveCount(0);
  }
  await shot(page, "retired");
});

// ─── Audit round 1 (PR #92): astra B2, M4, M5, M6, m7, m8 and sol B1 ────────────────────────────
const reopen = async (page: Page, taps: Taps) => {
  await page.reload();
  await page.locator("[data-fixture-ready]").waitFor();
  return order(page, taps);
};

for (const width of Object.keys(WIDTHS) as Width[]) test.describe(`round 1 at ${width}`, () => {
  const touch = width !== "desktop";
  test.use({ hasTouch: touch, isMobile: touch });

  test(`a reload during a give-back reconciles it and never repeats the refund, at ${width}`, async ({ page }) => {
    await open(page, width, "scenario=tote");
    const taps = new Taps(page);
    let panel = await order(page, taps);
    await taps.tap(panel.getByRole("button", { name: "Card", exact: true }), "Card");
    await expect(panel.getByText("Charge ฿1,900 on the terminal")).toBeVisible();
    // The owner switches product sales off after the guest's card was charged.
    await page.evaluate(() => (window as unknown as { productSales(flag: string): Promise<void> }).productSales("off"));
    await taps.tap(panel.getByRole("button", { name: "Confirm ฿1,900" }), "Confirm ฿1,900");
    await taps.tap(panel.getByRole("button", { name: "Give all the money back" }), "Give all the money back");
    await expect(panel.getByText("Refund ฿1,900 on the terminal")).toBeVisible();
    panel = await reopen(page, taps);
    const check = panel.getByTestId("check-previous");
    await expect(check).toContainText("Check previous refund");
    await expect(check).toContainText(/Card ฿1,900 · \d\d:\d\d/);
    await expect(check).toContainText("What does the terminal show?");
    await expect(panel.getByText(/on the terminal/)).toHaveCount(0);
    expect(await targets(panel.getByTestId("pay-panel"))).toEqual([]);
    await shot(page, "r1-give-back-check");
    await taps.tap(panel.getByRole("button", { name: "Given back", exact: true }), "Given back");
    const given = panel.getByTestId("money-given-back");
    await expect(given).toContainText("Card ฿1,900 taken");
    await expect(given).toContainText("Card ฿1,900 given back");
    await expect(given).toContainText("Kept · ฿0");
    await expect(panel.getByText("Nothing was taken")).toHaveCount(0);
    await shot(page, "r1-given-back");
    expect(await payments(page)).toHaveLength(0);
  });

  test(`a card part that is out survives a stray tap, and Add or change ends it first, at ${width}`, async ({ page }) => {
    await open(page, width, "");
    const taps = new Taps(page);
    const panel = await order(page, taps);
    await taps.tap(panel.getByRole("button", { name: "Card", exact: true }), "Card");
    await expect(panel.getByText("Charge ฿1,200 on the terminal")).toBeVisible();
    // Below 1024 px the order is a sheet: a tap beside it or Escape used to close it with the part out.
    if (!beside(WIDTHS[width])) await page.mouse.click(20, 12);
    await page.keyboard.press("Escape");
    await expect(panel.getByText("Charge ฿1,200 on the terminal")).toBeVisible();
    expect(await targets(panel.getByTestId("pay-panel"))).toEqual([]);
    await shot(page, "a05-card-out");
    await taps.tap(panel.getByRole("button", { name: "Not taken, add or change" }), "Not taken, add or change");
    await expect(panel.getByText(/on the terminal/)).toHaveCount(0);
    await expect(panel.getByRole("button", { name: "Card", exact: true })).toBeVisible();
    expect(await payments(page)).toHaveLength(0);
    // Paid the second time: the receipt takes the focus, so a screen reader reads it.
    await taps.tap(panel.getByRole("button", { name: "Card", exact: true }), "Card again");
    await taps.tap(panel.getByRole("button", { name: "Confirm ฿1,200" }), "Confirm ฿1,200");
    await expect(page.getByTestId("receipt-screen")).toBeVisible();
    await expect(page.getByTestId("receipt-screen").getByRole("heading").first()).toBeFocused();
    expect(await payments(page)).toMatchObject([{ method: "card", amount: 120000 }]);
    await shot(page, "a05-receipt-focus");
  });

  test(`a split reloads exactly as planned and the rest can change method, at ${width}`, async ({ page }) => {
    await open(page, width, "scenario=big");
    const taps = new Taps(page);
    let panel = await order(page, taps);
    await taps.tap(panel.getByRole("button", { name: "Split payment" }), "Split");
    await taps.tap(panel.getByLabel("Payment 1 method").getByText("Card", { exact: true }), "part 1 Card");
    await taps.tap(panel.getByLabel("Payment 2 method").getByText("Transfer", { exact: true }), "part 2 Transfer");
    await taps.type(panel.getByLabel("Payment 1 amount"), "3000", "part 1 amount");
    // Every split control is at least 44 × 44, with a mouse too (astra m8).
    expect(await targets(panel.getByTestId("pay-panel"))).toEqual([]);
    await shot(page, "r1-split-planned");
    await taps.tap(panel.getByRole("button", { name: "Charge ฿3,000" }), "Charge ฿3,000");
    await taps.tap(panel.getByRole("button", { name: "Confirm ฿3,000" }), "Confirm ฿3,000");
    panel = await reopen(page, taps);
    await expect(panel.getByText("Card ฿3,000 · taken")).toBeVisible();
    const planned = panel.locator('[data-testid="split-part"][data-state="planned"]');
    await expect(planned).toHaveCount(1);
    await expect(planned.locator("h3")).toHaveText("Payment 2 · rest");
    await expect(panel.getByLabel("Payment 2 amount")).toHaveText("2,000");
    await expect(panel.getByLabel("Payment 2 method").locator('[data-state="on"]')).toHaveText("Transfer");
    await expect(panel.getByText("Payment 3")).toHaveCount(0);
    await expect(page.getByTestId("order-panel-title")).toHaveText("Still to collect");
    await expect(page.getByTestId("pay-header-due")).toHaveText("฿2,000");
    expect(await targets(panel.getByTestId("pay-panel"))).toEqual([]);
    await shot(page, "r1-split-after-reload");
    await taps.tap(panel.getByLabel("Payment 2 method").getByText("PromptPay", { exact: true }), "part 2 PromptPay");
    await taps.tap(panel.getByRole("button", { name: "Charge ฿2,000" }), "Charge ฿2,000");
    await taps.tap(panel.getByRole("button", { name: "Confirm ฿2,000" }), "Confirm ฿2,000");
    await expect(page.getByTestId("receipt-screen")).toBeVisible();
    expect(await payments(page)).toMatchObject([{ method: "card", amount: 300000 }, { method: "promptpay", amount: 200000 }]);
  });

  test(`Check previous cash after a reload shows what was handed over and the change, at ${width}`, async ({ page }) => {
    await open(page, width, "scenario=big");
    const taps = new Taps(page);
    let panel = await order(page, taps);
    await taps.tap(panel.getByRole("button", { name: /^Cash/ }).first(), "Cash");
    await taps.type(panel.getByLabel("Cash received"), "5500", "cash received");
    await expect(panel.getByTestId("cash-change")).toHaveText("฿500");
    panel = await reopen(page, taps);
    const check = panel.getByTestId("check-previous");
    await expect(check).toContainText("Check previous cash");
    await expect(check.getByLabel("Cash received")).toHaveValue("5500");
    await expect(check.getByTestId("cash-change")).toHaveText("฿500");
    const taken = check.getByRole("button", { name: "Taken", exact: true });
    // With the keyboard up (the field focused), Taken stays reachable.
    await check.getByLabel("Cash received").focus();
    await taken.scrollIntoViewIfNeeded();
    expect(await inView(page, taken)).toBe(true);
    expect(await targets(panel.getByTestId("pay-panel"))).toEqual([]);
    await shot(page, "r1-previous-cash");
    await taps.tap(taken, "Taken");
    await expect(page.getByTestId("receipt-screen")).toBeVisible();
    expect(await payments(page)).toMatchObject([{ method: "cash", amount: 500000, received: 550000 }]);
  });

  test(`offline before the first method keeps the order and starts nothing, at ${width}`, async ({ page, context }) => {
    await open(page, width, "");
    const taps = new Taps(page);
    const panel = await order(page, taps);
    // The order is open and the till admitted; then the connection drops (auditor's cold disconnect).
    await expect(panel.getByRole("button", { name: "Card", exact: true })).toBeEnabled();
    await page.waitForLoadState("networkidle");
    await context.setOffline(true);
    await expect(panel.getByTestId("pay-offline-order")).toContainText("Offline");
    await expect(panel.getByRole("button", { name: "Card", exact: true })).toBeDisabled();
    await expect(page.getByText("This page didn’t open")).toHaveCount(0);
    await shot(page, "r1-offline-before-start");
    await context.setOffline(false);
    await taps.tap(panel.getByRole("button", { name: "Card", exact: true }), "Card");
    await expect(panel.getByText("Charge ฿1,200 on the terminal")).toBeVisible();
    await taps.tap(panel.getByRole("button", { name: "Confirm ฿1,200" }), "Confirm ฿1,200");
    await expect(page.getByTestId("receipt-screen")).toBeVisible();
    expect(await payments(page)).toHaveLength(1);
  });
});

test("a second tab's Charge on the same part shows Check previous payment, not a fresh charge (sol B1)", async ({ page }) => {
  await open(page, "landscape", "scenario=big");
  const taps = new Taps(page);
  const panel = await order(page, taps);
  await taps.tap(panel.getByRole("button", { name: "Split payment" }), "Split");
  await taps.tap(panel.getByLabel("Payment 1 method").getByText("Card", { exact: true }), "part 1 Card");
  await taps.type(panel.getByLabel("Payment 1 amount"), "3000", "part 1 amount");
  // Another tab on this till tapped the same Charge a moment earlier: the server instructs it, not this one.
  await page.evaluate((name) => (window as unknown as { payDesk: { raceNextCall(n: string): void } }).payDesk.raceNextCall(name), START_ARM);
  await taps.tap(panel.getByRole("button", { name: "Charge ฿3,000" }), "Charge ฿3,000");
  await expect(panel.getByTestId("check-previous")).toContainText(/Card ฿3,000 · \d\d:\d\d/);
  await expect(panel.getByText("Charge ฿3,000 on the terminal")).toHaveCount(0);
  await shot(page, "r1-second-tab");
  await taps.tap(panel.getByRole("button", { name: "Taken", exact: true }), "Taken");
  await expect(panel.getByText("Card ฿3,000 · taken")).toBeVisible();
});

test("offline after an instruction: Confirm waits, the banner says to retry, Retry sends the same step once", async ({ page, context }) => {
  await open(page, "landscape", "");
  const taps = new Taps(page);
  const panel = await order(page, taps);
  await taps.tap(panel.getByRole("button", { name: "PromptPay", exact: true }), "PromptPay");
  await expect(panel.getByText("Request ฿1,200 by PromptPay")).toBeVisible();
  await context.setOffline(true);
  await taps.tap(panel.getByRole("button", { name: "Confirm ฿1,200" }), "Confirm");
  await expect(panel.getByTestId("pay-offline")).toContainText("Retry once the connection is back");
  await expect(panel.getByRole("button", { name: "Retry" })).toBeDisabled();
  await context.setOffline(false);
  await taps.tap(panel.getByRole("button", { name: "Retry" }), "Retry");
  await expect(page.getByTestId("receipt-screen")).toBeVisible();
  expect(await payments(page)).toHaveLength(1);
});

test("a duplicated tab sees the payment as another tab's, and only the first tab's instruction stands", async ({ page, context }) => {
  await open(page, "landscape", "");
  const taps = new Taps(page);
  const first = await order(page, taps);
  await taps.tap(first.getByRole("button", { name: "Card", exact: true }), "Card");
  await expect(first.getByText("Charge ฿1,200 on the terminal")).toBeVisible();
  // Duplicate the tab: the same fixture database, the same sessionStorage (including this tab's key).
  const copied = await page.evaluate(() => Object.fromEntries(Object.entries(sessionStorage)));
  expect(copied["checkout.tabKey"]).toMatch(/^[A-Za-z0-9_-]{20,128}$/);
  const second = await context.newPage();
  await second.addInitScript((entries) => { if (!sessionStorage.length) for (const [k, v] of Object.entries(entries)) sessionStorage.setItem(k, v); }, copied);
  await open(second, "landscape", "");
  const other = second.getByRole("complementary", { name: "Order", exact: true });
  await expect(other.getByTestId("payment-elsewhere")).toContainText(/Payment in progress on Till \d+/);
  await expect(other.getByText(/on the terminal/)).toHaveCount(0);
  await expect(other.getByTestId("check-previous")).toHaveCount(0);
  expect(await second.evaluate(() => sessionStorage.getItem("checkout.tabKey"))).not.toBe(copied["checkout.tabKey"]);
  await shot(second, "r1-duplicated-tab");
  await second.close();
  // The first tab still owns it, and a reload keeps it this tab's: Check previous payment.
  await page.reload();
  await page.locator("[data-fixture-ready]").waitFor();
  const resumed = page.getByRole("complementary", { name: "Order", exact: true });
  await expect(resumed.getByTestId("check-previous")).toContainText(/Card ฿1,200 · \d\d:\d\d/);
  await taps.tap(resumed.getByRole("button", { name: "Taken", exact: true }), "Taken");
  await expect(page.getByTestId("receipt-screen")).toBeVisible();
  expect(await payments(page)).toHaveLength(1);
});

test("Swap that removes the last row keeps the money reachable: give it all back from an empty cart", async ({ page }) => {
  await open(page, "landscape", "scenario=tote");
  const taps = new Taps(page);
  const panel = await order(page, taps);
  await taps.tap(panel.getByRole("button", { name: "Card", exact: true }), "Card");
  await expect(panel.getByText("Charge ฿1,900 on the terminal")).toBeVisible();
  await page.evaluate(() => (window as unknown as { productSales(flag: string): Promise<void> }).productSales("off"));
  await taps.tap(panel.getByRole("button", { name: "Confirm ฿1,900" }), "Confirm ฿1,900");
  await taps.tap(panel.getByRole("button", { name: "Swap the item" }), "Swap the item");
  // The rows open for the swap; the tote is removed on its own row.
  await taps.tap(panel.getByRole("button", { name: /Beach tote/ }).first(), "Beach tote");
  await taps.tap(panel.getByRole("button", { name: /^Remove/ }).first(), "Remove");
  await expect(panel.getByText("No items yet")).toBeVisible();
  await taps.tap(panel.getByRole("button", { name: "Resume payment" }), "Resume payment");
  await taps.tap(panel.getByRole("button", { name: "Give back ฿1,900" }), "Give back ฿1,900");
  await expect(panel.getByText("Refund ฿1,900 on the terminal")).toBeVisible();
  await shot(page, "r1-swap-empty-give-back");
  await taps.tap(panel.getByRole("button", { name: "Given back", exact: true }), "Given back");
  await expect(panel.getByTestId("money-given-back")).toContainText("Kept · ฿0");
  expect(await payments(page)).toHaveLength(0);
});

test("a refused second split leg exposes give-back and lets the cashier cancel after verification", async ({ page }) => {
  await open(page, "landscape", "scenario=tote");
  const taps = new Taps(page);
  let panel = await order(page, taps);
  await panel.getByRole("button", { name: "Split payment" }).click();
  await panel.getByLabel("Payment 1 method").getByText("Card", { exact: true }).click();
  await panel.getByLabel("Payment 2 method").getByText("Transfer", { exact: true }).click();
  await panel.getByLabel("Payment 1 amount").fill("1000");
  await panel.getByRole("button", { name: "Charge ฿1,000" }).click();
  await panel.getByRole("button", { name: "Confirm ฿1,000" }).click();
  await expect(panel.getByText("Card ฿1,000 · taken")).toBeVisible();
  await page.evaluate(() => (window as unknown as { productSales(flag: string): Promise<void> }).productSales("off"));
  await panel.getByLabel("Payment 2 method").getByText("PromptPay", { exact: true }).click();
  await panel.getByRole("button", { name: "Charge ฿900" }).click();
  await expect(panel.getByTestId("pay-recovery")).toContainText("Money taken");
  await expect(panel.getByTestId("pay-instruction")).toHaveCount(0);
  panel = await reopen(page, taps);
  await expect(panel.getByRole("button", { name: "Swap the item" })).toBeVisible();
  await panel.getByRole("button", { name: "Give all the money back" }).click();
  await expect(panel.getByText("Refund ฿1,000 on the terminal")).toBeVisible();
  await panel.getByRole("button", { name: "Given back", exact: true }).click();
  await expect(panel.getByTestId("money-given-back")).toContainText("Kept · ฿0");
  await panel.getByRole("button", { name: "Review order" }).click();
  await expect(panel.getByTestId("pay-panel")).toHaveCount(0);
  await expect(panel.getByRole("button", { name: "Resume payment" })).toHaveCount(0);
  expect(await payments(page)).toEqual([]);
});

// ─── Audit round 3 (PR #92): an instructed Card can't be left behind, cash corrected twice ──
for (const width of Object.keys(WIDTHS) as Width[]) test.describe(`round 3 at ${width}`, () => {
  const touch = width !== "desktop";
  test.use({ hasTouch: touch, isMobile: touch });

  test(`an instructed Card holds the panel until staff say what the terminal did, at ${width}`, async ({ page }) => {
    await open(page, width, "");
    const taps = new Taps(page);
    const panel = await order(page, taps);
    await taps.tap(panel.getByRole("button", { name: "Card", exact: true }), "Card");
    await expect(panel.getByText("Charge ฿1,200 on the terminal")).toBeVisible();
    // The terminal may already have the money: no other method, no way back to the order.
    const tenders = panel.getByRole("group", { name: "Take payment by" });
    for (const tender of await tenders.getByRole("button").all()) await expect(tender).toBeDisabled();
    await expect(panel.getByRole("button", { name: "Order", exact: true })).toBeDisabled();
    await page.keyboard.press("Escape");
    await expect(panel.getByText("Charge ฿1,200 on the terminal")).toBeVisible();
    await expect.poll(() => liveAttempt(page)).toMatchObject({ status: "collecting" });
    await shot(page, "r3-card-held");
    // Nothing was taken: every method opens again, and leaving gives the order back to all tills.
    await taps.tap(panel.getByRole("button", { name: "Not taken", exact: true }), "Not taken");
    await expect(panel.getByText("Charge ฿1,200 on the terminal")).toHaveCount(0);
    await expect(panel.getByTestId("check-previous")).toHaveCount(0);
    await expect(tenders.getByRole("button", { name: "PromptPay", exact: true })).toBeEnabled();
    await taps.tap(panel.getByRole("button", { name: "Order", exact: true }), "Order");
    await expect(panel.getByTestId("pay-panel")).toHaveCount(0);
    await expect(panel.getByRole("button", { name: "Card", exact: true })).toBeEnabled();
    await expect.poll(() => liveAttempt(page)).toBeNull();
    expect(await payments(page)).toEqual([]);
  });

  test(`a second cash correction survives a second reload and is what Taken records, at ${width}`, async ({ page }) => {
    await open(page, width, "scenario=big");
    const taps = new Taps(page);
    let panel = await order(page, taps);
    await taps.tap(panel.getByRole("button", { name: /^Cash/ }).first(), "Cash");
    await taps.type(panel.getByLabel("Cash received"), "5500", "cash received");
    await expect(panel.getByTestId("cash-change")).toHaveText("฿500");
    panel = await reopen(page, taps);
    let check = panel.getByTestId("check-previous");
    await expect(check.getByLabel("Cash received")).toHaveValue("5500");
    await check.getByLabel("Cash received").fill("5600");
    await expect(check.getByTestId("cash-change")).toHaveText("฿600");
    panel = await reopen(page, taps);
    check = panel.getByTestId("check-previous");
    await expect(check.getByLabel("Cash received")).toHaveValue("5600");
    await expect(check.getByTestId("cash-change")).toHaveText("฿600");
    await shot(page, "r3-cash-second-reload");
    await taps.tap(check.getByRole("button", { name: "Taken", exact: true }), "Taken");
    await expect(page.getByTestId("receipt-screen")).toBeVisible();
    expect(await payments(page)).toMatchObject([{ method: "cash", amount: 500000, received: 560000 }]);
  });

});

test.describe("the phone's order sheet", () => {
  test.use({ hasTouch: true, isMobile: true });
  const back = (page: Page) => page.evaluate(() => history.back());
  async function card(page: Page, query: string) {
    await page.goto("/tests/browser/index.html");
    await open(page, "phone", `back=1&${query}`);
    const sheet = await order(page, new Taps(page));
    await sheet.getByRole("button", { name: "Card", exact: true }).tap();
    await expect(sheet.getByText("Charge ฿1,200 on the terminal")).toBeVisible({ timeout: 15_000 });
    return sheet;
  }

  for (const [how, stages] of [["in one call", ["confirming"]], ["one step at a time", ["confirming", "settling"]]] as const) test(`nothing closes it while a payment is confirmed and saved, ${how}`, async ({ page }) => {
    const sheet = await card(page, "net=1200");
    if (stages.length > 1) await cutOff(page, RECORD_SETTLE);
    await sheet.getByRole("button", { name: "Confirm ฿1,200" }).tap();
    // While the card's answer is saved, and while the order is settled where that takes a call of its own.
    for (const doing of stages) {
      if (doing === "settling") await expect(sheet.getByText("Saving the sale…")).toBeVisible();
      await expect(sheet.getByRole("button", { name: "Close order" })).toBeDisabled();
      await page.keyboard.press("Escape");
      await page.touchscreen.tap(195, 4);
      await back(page);
      await page.waitForTimeout(250);
      await expect(sheet, doing).toBeVisible();
    }
    await expect(page.getByTestId("receipt-screen")).toBeVisible({ timeout: 15_000 });
    expect(await payments(page)).toMatchObject([{ method: "card", amount: 120000 }]);
  });

  test("Back closes it while the terminal is waited for, and the same instruction shows when it is opened again", async ({ page }) => {
    const sheet = await card(page, "");
    await page.waitForTimeout(150);
    await back(page);
    await expect(sheet).toHaveCount(0);
    expect(page.url()).toContain("/pay-desk.html");
    await order(page, new Taps(page));
    await expect(sheet.getByText("Charge ฿1,200 on the terminal")).toBeVisible();
    await expect(sheet.getByTestId("check-previous")).toHaveCount(0);
    expect(await payments(page)).toEqual([]);
  });
});

test("Escape leaves the panel only while nothing is out", async ({ page }) => {
  await open(page, "landscape", "");
  const panel = page.getByRole("complementary", { name: "Order", exact: true });
  await panel.getByRole("button", { name: "Split payment", exact: true }).click();
  await panel.getByLabel("Payment 1 amount").fill("700");
  await page.keyboard.press("Escape");
  await expect(panel.getByTestId("pay-panel")).toHaveCount(0);
  await expect(panel.getByRole("button", { name: "Card", exact: true })).toBeEnabled();
  // A card checked after a reload is money that may be out: Escape keeps the question on screen.
  await panel.getByRole("button", { name: "Card", exact: true }).click();
  await expect(panel.getByText("Charge ฿1,200 on the terminal")).toBeVisible();
  await page.reload();
  await page.locator("[data-fixture-ready]").waitFor();
  await expect(panel.getByTestId("check-previous")).toContainText(/Card ฿1,200 · \d\d:\d\d/);
  await panel.getByRole("button", { name: "Taken", exact: true }).focus();
  await page.keyboard.press("Escape");
  await expect(panel.getByTestId("check-previous")).toBeVisible();
  await expect(panel.getByRole("button", { name: "Order", exact: true })).toBeDisabled();
  expect(await payments(page)).toEqual([]);
});

// ─── PR #93 round 3 (astra B1, B2) ──────────────────────────────────────────────────────────────
type Desk = {
  runFixtureMutation(name: string, args: object): Promise<{ status: string } & Record<string, unknown>>;
  fixtureRows(table: string): Promise<Record<string, unknown>[]>;
  setStaff(staff: { role: "cashier" | "manager"; email: string }): Promise<void>;
};
type OtherTill = { tillId: string; label: string; deviceKey: string; load: object };

/** Another till (another browser): its own device key, made a till by its own first visit. */
const otherTill = (page: Page) => page.evaluate(async () => {
  const deviceKey = "other-till-device-key-0001";
  const desk = (window as unknown as { payDesk: Desk }).payDesk;
  const { tillId } = await desk.runFixtureMutation("commerce/tills:acknowledge", { deviceKey }) as unknown as { tillId: string };
  const till = (await desk.fixtureRows("tills")).find((row) => row._id === tillId)!;
  return { tillId, label: `Till ${till.number}`, deviceKey, load: { tillId, deviceKey } } satisfies OtherTill;
});

/** The collecting attempt on this page's order, as stored. */
const liveAttempt = (page: Page) => page.evaluate(async () => {
  const orderId = sessionStorage.getItem("pay-desk-fixture-order");
  const rows = await (window as unknown as { payDesk: Desk }).payDesk.fixtureRows("paymentAttempts") as { _id: string; orderId: string; status: string; ownerRevision: number; tillId: string; notifyGuest?: boolean }[];
  return rows.find((row) => row.orderId === orderId && row.status === "collecting") ?? null;
});

/** Till B's cashier (Nok) accepts the handed-over payment, records nothing, and sends it back to Till A. */
async function handBack(page: Page, tillB: OtherTill) {
  const attempt = (await liveAttempt(page))!;
  await page.evaluate(async ({ tillB, attempt }) => {
    const desk = (window as unknown as { payDesk: Desk }).payDesk;
    const orderId = sessionStorage.getItem("pay-desk-fixture-order")!;
    const tillA = localStorage.getItem("checkout.tillId")!;
    const own = { tillId: tillB.tillId, tabKey: "other-till-tab-key-000001" };
    await desk.setStaff({ role: "cashier", email: "nok@example.com" });
    const accepted = await desk.runFixtureMutation("pos/commands/handoverPaymentAttempt:takeOverPaymentAttempt", { ...own, load: tillB.load, orderId, expectedOwnerRevision: attempt.ownerRevision });
    if (accepted.status !== "taken_over") throw new Error(JSON.stringify(accepted));
    const released = await desk.runFixtureMutation("pos/commands/handoverPaymentAttempt:releasePaymentAttempt", { ...own, attemptId: attempt._id, ownerRevision: attempt.ownerRevision + 1, nextTillId: tillA });
    if (released.status !== "released") throw new Error(JSON.stringify(released));
    await desk.setStaff({ role: "cashier", email: "ploy@example.com" });
  }, { tillB, attempt });
}

const queuedConfirmation = (page: Page) => page.evaluate(async () =>
  ((await (window as unknown as { payDesk: Desk }).payDesk.fixtureRows("bookings")).find((row) => row._id === "fxbkg000001") as { confirmationEmailsQueuedAt?: number }).confirmationEmailsQueuedAt !== undefined);

for (const width of Object.keys(WIDTHS) as Width[]) test.describe(`PR 93 round 3 at ${width}`, () => {
  const touch = width !== "desktop";
  test.use({ hasTouch: touch, isMobile: touch });

  test(`B1: a card payment handed A → B → A shows Check previous payment on the still-open original, never a second charge, at ${width}`, async ({ page }) => {
    await open(page, width, "role=cashier");
    const taps = new Taps(page);
    const panel = await order(page, taps);
    await taps.tap(panel.getByRole("button", { name: "Card", exact: true }), "Card");
    await expect(panel.getByText("Charge ฿1,200 on the terminal")).toBeVisible();
    const tillB = await otherTill(page);
    const tillA = await page.evaluate(() => localStorage.getItem("checkout.tillId"));
    const attempt = (await liveAttempt(page))!;
    await taps.tap(panel.getByRole("button", { name: "Hand over", exact: true }), "Hand over");
    await taps.tap(panel.getByRole("button", { name: `Hand over to ${tillB.label}` }), "Hand over to B");
    await expect(panel.getByText(`Handed over to ${tillB.label}`, { exact: true })).toBeVisible();
    await expect.poll(() => liveAttempt(page)).toMatchObject({ _id: attempt._id, tillId: tillB.tillId, ownerRevision: attempt.ownerRevision + 1 });
    await handBack(page, tillB);
    await expect.poll(() => liveAttempt(page)).toMatchObject({ _id: attempt._id, tillId: tillA, ownerRevision: attempt.ownerRevision + 3 });
    const receiving = panel.getByTestId("payment-handed-here");
    await expect(receiving.getByText("Handed over to this till", { exact: true })).toBeVisible();
    await expect(receiving.getByText(`Till ${await page.evaluate(async (id) => (await (window as unknown as { payDesk: Desk }).payDesk.fixtureRows("tills")).find((row) => row._id === id)!.number, tillA)}`, { exact: true })).toBeVisible();
    await taps.tap(panel.getByRole("button", { name: "Accept the payment" }), "Accept the payment");
    await expect(panel.getByTestId("check-previous")).toContainText(/Card ฿1,200 · \d\d:\d\d/);
    await expect(panel.getByText("on the terminal")).toHaveCount(0);
    await expect(panel.getByRole("button", { name: /^Confirm/ })).toHaveCount(0);
    await shot(page, "r3-hand-back-check");
    await taps.tap(panel.getByRole("button", { name: "Taken", exact: true }), "Taken");
    // The fixture pins this browser's clock to 19 Nov while its server runs today, so a cashier's
    // same-day receipt scope hides the receipt here: check what was recorded instead.
    await expect.poll(() => payments(page)).toMatchObject([{ method: "card", amount: 120000 }]);
    await expect(page.getByTestId("check-previous")).toHaveCount(0);
    console.log(`hand back ${width}: ${JSON.stringify(taps.summary().log)}`);
  });

  test(`B2: a checked booking email survives a reload and is queued at settlement, at ${width}`, async ({ page }) => {
    await open(page, width, "scenario=stay");
    const taps = new Taps(page);
    const panel = await order(page, taps);
    await taps.tap(panel.getByRole("button", { name: "Card", exact: true }), "Card");
    await expect(panel.getByText(/Charge ฿[\d,]+ on the terminal/)).toBeVisible();
    const email = () => panel.getByRole("checkbox", { name: "Send booking payment confirmation email" });
    await taps.tap(email(), "email");
    await expect(email()).toBeChecked();
    await expect.poll(async () => (await liveAttempt(page))?.notifyGuest).toBe(true);
    await page.reload();
    await page.locator("[data-fixture-ready]").waitFor();
    const resumed = await order(page, taps);
    await expect(resumed.getByTestId("check-previous")).toBeVisible();
    await expect(resumed.getByRole("checkbox", { name: "Send booking payment confirmation email" })).toBeChecked();
    await shot(page, "r3-email-reloaded");
    await taps.tap(resumed.getByRole("button", { name: "Taken", exact: true }), "Taken");
    await expect(page.getByTestId("receipt-screen")).toBeVisible();
    expect(await queuedConfirmation(page)).toBe(true);
  });

  test(`B2: the till a checked booking payment is handed to shows the choice and sends it, at ${width}`, async ({ page }) => {
    await open(page, width, "scenario=stay&role=cashier");
    const taps = new Taps(page);
    const panel = await order(page, taps);
    await taps.tap(panel.getByRole("button", { name: "Card", exact: true }), "Card");
    await taps.tap(panel.getByRole("checkbox", { name: "Send booking payment confirmation email" }), "email");
    await expect.poll(async () => (await liveAttempt(page))?.notifyGuest).toBe(true);
    const tillB = await otherTill(page);
    await taps.tap(panel.getByRole("button", { name: "Hand over", exact: true }), "Hand over");
    await taps.tap(panel.getByRole("button", { name: `Hand over to ${tillB.label}` }), "Hand over to B");
    await expect(panel.getByText(`Handed over to ${tillB.label}`)).toBeVisible();
    // This browser becomes Till B with its own cashier (Nok), as another device would.
    await page.evaluate(async (tillB) => {
      localStorage.setItem("checkout.deviceKey", tillB.deviceKey);
      localStorage.setItem("checkout.tillId", tillB.tillId);
      await (window as unknown as { payDesk: Desk }).payDesk.setStaff({ role: "cashier", email: "nok@example.com" });
    }, tillB);
    await page.reload();
    await page.locator("[data-fixture-ready]").waitFor();
    const onB = await order(page, taps);
    const receiving = onB.getByTestId("payment-handed-here");
    await expect(receiving.getByText("Handed over to this till", { exact: true })).toBeVisible();
    await expect(receiving.getByText(tillB.label, { exact: true })).toBeVisible();
    await expect.poll(() => liveAttempt(page)).toMatchObject({ tillId: tillB.tillId, notifyGuest: true });
    await taps.tap(onB.getByRole("button", { name: "Accept the payment" }), "Accept the payment");
    await expect(onB.getByTestId("check-previous")).toBeVisible();
    await expect(onB.getByRole("checkbox", { name: "Send booking payment confirmation email" })).toBeChecked();
    await shot(page, "r3-email-handed-over");
    await taps.tap(onB.getByRole("button", { name: "Taken", exact: true }), "Taken");
    // As above: a cashier's receipt is out of scope under the fixture's pinned browser clock.
    await expect.poll(() => queuedConfirmation(page)).toBe(true);
    expect(await payments(page)).toHaveLength(1);
  });
});

// ─── Audit rounds 4 and 5 (PR #92): what is recorded is the instruction the panel showed last ──
for (const width of Object.keys(WIDTHS) as Width[]) test.describe(`round 5 at ${width}`, () => {
  const touch = width !== "desktop";
  test.use({ hasTouch: touch, isMobile: touch });

  test(`a bill tried on Card and paid by PromptPay is recorded as PromptPay, never Card (astra r5 blocker 1), at ${width}`, async ({ page }) => {
    await open(page, width, "");
    const taps = new Taps(page);
    let panel = await order(page, taps);
    await taps.tap(panel.getByRole("button", { name: "Card", exact: true }), "Card");
    await expect(panel.getByText("Charge ฿1,200 on the terminal")).toBeVisible();
    // The guest changes their mind before the terminal is used, and the till reloads after the transfer.
    await taps.tap(panel.getByRole("button", { name: "Not taken", exact: true }), "Not taken");
    await taps.tap(panel.getByRole("button", { name: "PromptPay", exact: true }), "PromptPay");
    await expect(panel.getByText("Request ฿1,200 by PromptPay")).toBeVisible();
    panel = await reopen(page, taps);
    await expect(panel.getByTestId("check-previous")).toContainText(/PromptPay ฿1,200 · \d\d:\d\d/);
    await expect(panel.getByTestId("check-previous")).not.toContainText("Card");
    await shot(page, "r5-promptpay-check");
    await taps.tap(panel.getByRole("button", { name: "Taken", exact: true }), "Taken");
    await expect(page.getByTestId("receipt-screen")).toBeVisible();
    expect(await payments(page)).toMatchObject([{ method: "promptpay", amount: 120000 }]);
    expect(await payments(page)).toHaveLength(1);
  });

  test(`after Not taken a second Card is its own instruction, so the next check records it once (astra r5 major), at ${width}`, async ({ page }) => {
    await open(page, width, "");
    const taps = new Taps(page);
    let panel = await order(page, taps);
    for (const approved of [false, true]) {
      await taps.tap(panel.getByRole("button", { name: "Card", exact: true }), "Card");
      await expect(panel.getByText("Charge ฿1,200 on the terminal")).toBeVisible();
      if (!approved) await taps.tap(panel.getByRole("button", { name: "Not taken", exact: true }), "Not taken");
    }
    // The second try is approved; the till reloads before Confirm.
    panel = await reopen(page, taps);
    await expect(panel.getByTestId("check-previous")).toContainText(/Card ฿1,200 · \d\d:\d\d/);
    await taps.tap(panel.getByRole("button", { name: "Taken", exact: true }), "Taken");
    await expect(page.getByTestId("receipt-screen")).toBeVisible();
    expect(await payments(page)).toMatchObject([{ method: "card", amount: 120000 }]);
    expect(await payments(page)).toHaveLength(1);
  });
});

test("the instruction waits for the server: no answer shows none, and one that never arrived is asked again", async ({ page }) => {
  await open(page, "landscape", "");
  const panel = page.getByRole("complementary", { name: "Order", exact: true });
  await expect(panel.getByRole("button", { name: "Card", exact: true })).toBeEnabled();
  // The call that starts and arms, and starting alone, which is sent when that one fails.
  const restore = await cutOff(page, START_ARM, "pos/commands/startPaymentAttempt:startPaymentAttempt");
  await panel.getByRole("button", { name: "Card", exact: true }).click();
  await expect(panel.getByTestId("pay-offline")).toContainText("No answer from the server");
  await expect(panel.getByTestId("pay-instruction")).toHaveCount(0);
  restore();
  await panel.getByRole("button", { name: "Retry" }).click();
  await expect(panel.getByText("Charge ฿1,200 on the terminal")).toBeVisible();
  await panel.getByRole("button", { name: "Confirm ฿1,200" }).click();
  await expect(page.getByTestId("receipt-screen")).toBeVisible();
  expect(await payments(page)).toMatchObject([{ method: "card", amount: 120000 }]);
});

test("a product shortage is confirmed in the Products box before any payment instruction", async ({ page }) => {
  await open(page, "phone", "scenario=tote&shortage=1");
  const panel = await order(page, new Taps(page));
  await panel.getByRole("button", { name: "Card", exact: true }).click();
  // Warn: the Products box shows the shortage and keeps the instruction back until the cashier ticks it.
  await expect(panel.getByRole("heading", { name: "Products · 1 short" })).toBeVisible();
  await expect(panel.getByTestId("pay-instruction")).toHaveCount(0);
  await expect(panel.getByRole("button", { name: "Card", exact: true })).toBeDisabled();
  await panel.getByRole("checkbox", { name: "Yes, 1 × Beach tote are here" }).check();
  await panel.getByRole("button", { name: "Card", exact: true }).click();
  await expect(panel.getByText("Charge ฿1,900 on the terminal")).toBeVisible();
  await panel.getByRole("button", { name: "Confirm ฿1,900" }).click();
  await expect(page.getByTestId("receipt-screen")).toBeVisible();
  expect(await payments(page)).toMatchObject([{ method: "card", amount: 190000 }]);
  const balances = await page.evaluate(() => (window as unknown as { payDesk: { fixtureRows(t: string): Promise<unknown[]> } }).payDesk.fixtureRows("stockLevels"));
  expect(balances).toContainEqual(expect.objectContaining({ onHand: -1, needsRecount: true }));
});

test("reviews a Thai product deposit and collects it with a fixed product", async ({ page }) => {
  await page.setViewportSize(WIDTHS.landscape);
  await page.goto("/tests/browser/pay-desk.html?scenario=range");
  await page.locator("[data-fixture-ready]").waitFor();

  const panel = page.getByRole("complementary", { name: "Order", exact: true });
  await expect(panel.getByTestId("order-due")).toHaveText("฿150");
  await page.getByRole("tab", { name: "สินค้า", exact: true }).click();
  const offer = page.locator("form").filter({ hasText: "Custom tea box" });
  const add = offer.getByRole("button", { name: "เพิ่ม Custom tea box" });
  const terms = "ราคาสุดท้ายขึ้นอยู่กับบรรจุภัณฑ์ที่เลือก";
  const policy = "คืนเงินมัดจำเต็มจำนวนเมื่อยกเลิกก่อนวันรับสินค้า";
  await expect(offer).toContainText(terms);
  await expect(offer).toContainText(policy);
  await expect(offer).toContainText("เงินมัดจำที่ต้องจ่ายตอนนี้ ฿100 × 1 = ฿100");
  const deadline = new Date(Date.now() + 7 * 86_400_000).toISOString().slice(0, 10);
  await offer.getByLabel("กำหนดรับสินค้า (เวลาไทย)").fill(deadline);
  await expect(add).toBeDisabled();
  await offer.getByRole("checkbox").check();
  await offer.getByRole("spinbutton").fill("2");
  await expect(offer).toContainText("ช่วงราคารวม ฿700–฿1,000");
  await expect(offer).toContainText("เงินมัดจำที่ต้องจ่ายตอนนี้ ฿100 × 2 = ฿200");
  await expect(add).toBeDisabled();
  await offer.getByRole("checkbox").check();
  await add.click();

  await expect(panel.getByTestId("order-due")).toHaveText("฿350");
  await panel.getByRole("button", { name: "Card", exact: true }).click();
  await expect(panel.getByText("Charge ฿350 on the terminal")).toBeVisible();
  await panel.getByRole("button", { name: "Confirm ฿350" }).click();
  const receipt = page.getByTestId("receipt-screen");
  await expect(receipt).toContainText("Fixed travel case");
  await expect(receipt).toContainText(terms);
  await expect(receipt).toContainText(policy);
  expect(await payments(page)).toMatchObject([{ method: "card", amount: 35000 }]);
});

for (const width of ["phone", "desktop"] as const) test(`an empty list under Orders says what to do next, at ${width}`, async ({ page }) => {
  await open(page, width, "scenario=shop&role=manager");
  await page.getByRole("button", { name: /^(Orders|Open orders)/ }).first().click();
  const orders = page.getByRole("dialog");
  await orders.getByText("Paid", { exact: true }).click();
  await expect(orders.getByText("No paid orders yet. An order shows here once it is paid; open one still to pay under Unpaid.")).toBeVisible();
  await orders.getByText("Returned", { exact: true }).click();
  await expect(orders.getByText("No returned orders yet.")).toBeVisible();
  await orders.getByText("Discarded", { exact: true }).click();
  await expect(orders.getByText("No discarded orders.")).toBeVisible();
});

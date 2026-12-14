import { expect, test, type Locator, type Page } from "@playwright/test";
import { DESK_NOW } from "./helpers/desk-taps";

/*
 * Six desk tasks at iPad landscape (the primary device) and phone size, counted the way the other
 * "in N taps" specs count, plus what they leave out: the tap that focuses a field before typing
 * counts (unless the field already has focus), each sheet, dialog or screen the task passes through
 * counts, and so does every pixel the person would have to scroll to reach a target.
 *   a  two retail items, card                  b  split cash + card, ฿1,000 note handed over
 *   c  coupon, then card                       d  a stay balance with its spa visit, cash, print
 *   e  refund one line to the original card    f  reopen a paid receipt and print it again
 * Each task also checks what was recorded, so a layout change can't change the money.
 * UX_CHECKOUT_SHOTS=<dir> saves a screenshot after every step in output/ux-checkout/<dir>/
 * (gitignored). UX_CHECKOUT_BASELINE=1 only logs the counts, for measuring an older build.
 */

const VIEWPORTS = { ipad: { width: 1180, height: 820 }, phone: { width: 390, height: 844 } } as const;
type Size = keyof typeof VIEWPORTS;
const SHOTS = process.env.UX_CHECKOUT_SHOTS;
const BASELINE = process.env.UX_CHECKOUT_BASELINE === "1";

type Counts = { screens: number; taps: number; typed: number; scrollPx: number };

class Census {
  screens = 1;
  taps = 0;
  typed = 0;
  scrollPx = 0;
  readonly log: string[] = [];
  private step = 0;
  constructor(private page: Page, private task: string, private size: Size) {}

  /** Pixels the target sits outside the viewport or its scrolling ancestors. */
  private distance(target: Locator) {
    return target.evaluate((el) => {
      const r = el.getBoundingClientRect();
      let d = Math.max(0, r.bottom - window.innerHeight, -r.top);
      for (let node = el.parentElement; node && node !== document.body; node = node.parentElement) {
        if (!/(auto|scroll)/.test(getComputedStyle(node).overflowY)) continue;
        const p = node.getBoundingClientRect();
        d = Math.max(d, r.bottom - p.bottom, p.top - r.top);
      }
      return Math.round(Math.max(0, d));
    });
  }

  private async reach(target: Locator, label: string) {
    await expect(target).toBeVisible();
    const d = await this.distance(target);
    if (d > 0) {
      this.scrollPx += d;
      this.log.push(`scroll ${d}px to ${label}`);
      await target.scrollIntoViewIfNeeded();
    }
  }

  async shot(label: string) {
    if (!SHOTS) return;
    await this.page.waitForTimeout(400);
    await this.page.screenshot({ path: `output/ux-checkout/${SHOTS}/${this.task}-${this.size}-${String(++this.step).padStart(2, "0")}-${label.replace(/[^\w]+/g, "-")}.png` });
  }

  screen(label: string) {
    this.screens += 1;
    this.log.push(`[${label}]`);
  }

  async tap(target: Locator, label: string) {
    await this.reach(target, label);
    await target.click();
    this.taps += 1;
    this.log.push(`tap ${label}`);
    await this.shot(label);
  }

  /** A 1 s hold-to-confirm, counted as one tap. */
  async hold(target: Locator, label: string) {
    await this.reach(target, label);
    await expect(target).toBeEnabled();
    await target.press("Space", { delay: 1100 });
    this.taps += 1;
    this.log.push(`hold ${label}`);
    await this.shot(label);
  }

  async type(target: Locator, text: string, label: string) {
    await this.reach(target, label);
    if (!(await target.evaluate((el) => el === document.activeElement))) {
      await target.click();
      this.taps += 1;
      this.log.push(`tap ${label} field`);
    }
    await target.fill(text);
    this.typed += 1;
    this.log.push(`type ${label}`);
    await this.shot(label);
  }

  /** Logs the row for the before/after table and checks the counts the task now takes. */
  expect(counts: Record<Size, Counts>) {
    const got = { screens: this.screens, taps: this.taps, typed: this.typed, scrollPx: this.scrollPx };
    console.log(`| ${this.task} | ${this.size} | ${got.screens} | ${got.taps} | ${got.typed} | ${got.scrollPx} | ${this.log.join(" → ")}`);
    if (!BASELINE) expect(got, this.log.join("\n")).toEqual(counts[this.size]);
  }
}

async function open(page: Page, url: string) {
  await page.goto(url);
  await page.locator("[data-fixture-ready]").waitFor();
  await page.waitForTimeout(300);
}

/** The order: beside the catalog on iPad; on a phone the sheet, one tap and one more surface. */
async function order(page: Page, size: Size, c: Census) {
  if (size === "ipad") return page.getByRole("complementary", { name: "Order", exact: true });
  await c.tap(page.getByRole("button", { name: /open the order/ }), "View order");
  c.screen("order sheet");
  return page.getByRole("dialog");
}

const tenders = (page: Page) => page.evaluate(() => window.fixture.settledTenders());
const receipt = (page: Page) => page.getByRole("article", { name: "Receipt", includeHidden: true });

for (const size of Object.keys(VIEWPORTS) as Size[]) test.describe(size, () => {
  test.use({ viewport: VIEWPORTS[size], hasTouch: true });

  test("a · two retail items paid by card", async ({ page }) => {
    await open(page, "/tests/browser/staff-roles.html?role=manager");
    const c = new Census(page, "a", size);
    await c.shot("start");
    const basket = page.getByRole("button", { name: /Breakfast basket each.*Add to order/ });
    await c.tap(basket, "Breakfast basket");
    await c.tap(basket, "Breakfast basket again");
    const panel = await order(page, size, c);
    await expect(panel.getByTestId("order-due")).toHaveText("฿900");
    await c.tap(panel.getByRole("button", { name: "Card", exact: true }), "Card");
    await c.tap(panel.getByRole("button", { name: "Confirm ฿900 card" }), "Confirm ฿900 card");
    await expect(page.getByRole("heading", { name: /^Receipt R-/ })).toBeVisible();
    c.screen("receipt");
    c.expect({ ipad: { screens: 2, taps: 4, typed: 0, scrollPx: 0 }, phone: { screens: 3, taps: 5, typed: 0, scrollPx: 0 } });
    expect(await tenders(page)).toEqual([[{ method: "card", amount: 90_000 }]]);
  });

  test("b · split ฿700 cash from a ฿1,000 note + ฿500 card: the change is on screen", async ({ page }) => {
    await open(page, "/tests/browser/staff-roles.html?role=cashier&scenario=spa");
    const c = new Census(page, "b", size);
    const panel = await order(page, size, c);
    await c.tap(panel.getByRole("button", { name: "Split payment", exact: true }), "Split");
    await c.type(panel.getByLabel("Payment 1 amount"), "700", "cash part");
    if (!BASELINE) {
      const notes = panel.getByRole("group", { name: "Notes handed over for payment 1" });
      await expect(notes.getByRole("button")).toHaveText(["฿1,000", "฿2,000"]);
      await expect(panel.getByTestId("split-change-1")).toBeEmpty();
      await c.tap(notes.getByRole("button", { name: "฿1,000", exact: true }), "฿1,000 handed over");
      await expect(panel.getByTestId("split-change-1")).toHaveText("Give change ฿300 (not printed on receipt)");
    }
    await c.tap(panel.getByRole("radiogroup", { name: "Payment 2 method" }).getByRole("radio", { name: "Card", exact: true }), "part 2 Card");
    if (!BASELINE) await expect(panel.getByTestId("split-change-1")).toHaveText("Give change ฿300 (not printed on receipt)");
    await c.tap(panel.getByRole("button", { name: "Confirm ฿700 cash + ฿500 card" }), "Confirm");
    await expect(page.getByRole("heading", { name: /^Receipt R-/ })).toBeVisible();
    c.screen("receipt");
    // Before: the same 4 taps (Split, the amount field, Card, Confirm) and the change worked out in
    // one's head. Now Split opens on the amount and the ฿1,000 note shows ฿300 to give back.
    c.expect({ ipad: { screens: 2, taps: 4, typed: 1, scrollPx: 0 }, phone: { screens: 3, taps: 5, typed: 1, scrollPx: 0 } });
    // The note only shows the change: what is recorded is exactly the two parts.
    expect(await tenders(page)).toEqual([[{ method: "cash", amount: 70_000 }, { method: "card", amount: 50_000 }]]);
    const rows = await page.evaluate(() => window.fixture.payments());
    expect(rows.map(({ method, amount, received }) => ({ method, amount, received }))).toEqual([
      { method: "cash", amount: 70_000, received: undefined },
      { method: "card", amount: 50_000, received: undefined },
    ]);
  });

  test("c · coupon, then card", async ({ page }) => {
    await open(page, "/tests/browser/checkout.html?scenario=coupon-entry");
    const c = new Census(page, "c", size);
    const panel = await order(page, size, c);
    await c.tap(panel.getByRole("button", { name: /^Add coupon/ }), "Add coupon");
    await c.type(panel.getByRole("textbox", { name: "Coupon code or offer link" }), "DCNT-SPA-500", "coupon code");
    await c.tap(panel.getByRole("button", { name: "Apply", exact: true }), "Apply");
    await expect(panel.getByTestId("order-coupon")).toContainText("Saves ฿500");
    await expect(panel.getByTestId("order-due")).toHaveText("฿1,750");
    await c.tap(panel.getByRole("button", { name: "Card", exact: true }), "Card");
    await c.tap(panel.getByRole("button", { name: "Confirm ฿1,750 card" }), "Confirm ฿1,750 card");
    await expect(page.getByRole("heading", { name: /^Receipt R-/ })).toBeVisible();
    c.screen("receipt");
    c.expect({ ipad: { screens: 2, taps: 4, typed: 1, scrollPx: 0 }, phone: { screens: 3, taps: 5, typed: 1, scrollPx: 0 } });
    await expect(receipt(page)).toContainText("Coupon DCNT-SPA-500");
    await expect(receipt(page)).toContainText(/Card\s*฿1,750/);
  });

  test("d · a stay balance with its spa visit, by cash, receipt printed", async ({ page }) => {
    await page.clock.setFixedTime(DESK_NOW);
    await open(page, `/tests/browser/booking-desk.html?prefs=${encodeURIComponent(JSON.stringify({ hotel: { calendar: "hotel", view: "month", updatedAt: 1 } }))}`);
    const c = new Census(page, "d", size);
    await c.tap(page.locator("[data-slot=event-calendar-event]", { hasText: "Anna Schmidt" }).first(), "Anna's stay");
    c.screen("stay");
    await c.tap(page.getByRole("dialog", { name: "Booking for Anna Schmidt" }).getByRole("button", { name: "Take payment ฿27,500" }), "Take payment ฿27,500");
    c.screen("checkout");
    await expect(page.locator("[data-route=order]")).toBeVisible();
    const panel = await order(page, size, c);
    await c.tap(panel.getByRole("button", { name: "Cash ฿27,500", exact: true }), "Cash ฿27,500");
    await c.tap(page.getByRole("button", { name: "Confirm cash · ฿27,500 received · no change" }), "Confirm cash");
    c.screen("receipt");
    const print = page.getByRole("button", { name: "Print", exact: true });
    if (!BASELINE) await expect(print).toContainText(/^Print/);
    await c.tap(print, "Print");
    await expect(page.locator("body")).toHaveAttribute("data-printed", "1");
    // The stay's cash tender itself, as recorded: ฿27,500 taken, ฿27,500 received.
    expect(await page.evaluate(() => window.desk.payments())).toMatchObject([{ method: "cash", amount: 2_750_000, received: 2_750_000 }]);
    c.expect({ ipad: { screens: 4, taps: 5, typed: 0, scrollPx: 0 }, phone: { screens: 5, taps: 6, typed: 0, scrollPx: 0 } });
  });

  test("e · refund one line to the card it was paid with", async ({ page }) => {
    await open(page, "/tests/browser/staff-roles.html?role=manager&scenario=refund");
    const c = new Census(page, "e", size);
    const items = page.getByTestId("receipt-items");
    await c.tap(items.getByRole("button", { name: "Refund Foot spa 45" }), "Refund Foot spa 45");
    const form = items.getByRole("form", { name: "Refund", exact: true });
    await expect(form.getByRole("radiogroup", { name: "Refund to" }).getByRole("radio", { name: "Card", exact: true })).toBeChecked();
    await c.tap(form.getByRole("radio", { name: "Cut short" }), "reason Cut short");
    await c.tap(form.getByRole("radio", { name: "All", exact: true }), "All");
    const record = form.getByRole("button", { name: "Hold to refund ฿600" });
    // Money out is never styled as the primary action.
    expect(await record.evaluate((el) => getComputedStyle(el).color)).not.toBe(await record.evaluate((el) => getComputedStyle(el).backgroundColor));
    await c.hold(record, "Hold to refund ฿600");
    await expect(items.locator("[data-line-note]")).toHaveText("Refunded ฿600 · Short treatment");
    c.expect({ ipad: { screens: 1, taps: 4, typed: 0, scrollPx: 0 }, phone: { screens: 1, taps: 4, typed: 0, scrollPx: 0 } });
    expect(await page.evaluate(() => window.fixture.recordedRefunds())).toMatchObject([{ amount: 60_000, method: "card", reason: "Short treatment" }]);
  });

  test("f · reopen a paid receipt and print it again", async ({ page }) => {
    await page.addInitScript(() => { window.print = () => { document.body.dataset.printed = "1"; }; });
    await open(page, "/tests/browser/staff-roles.html?role=manager&scenario=paid");
    await page.getByRole("button", { name: "New sale", exact: true }).click();
    const paid = (await tenders(page)).length;
    const c = new Census(page, "f", size);
    await c.tap(page.getByRole("button", { name: "Orders", exact: true }), "Orders");
    c.screen("orders");
    const dialog = page.getByRole("dialog", { name: "Orders" });
    await c.tap(dialog.getByRole("radio", { name: "Paid", exact: true }), "Paid");
    await c.tap(dialog.getByRole("button", { name: /^Order #1043/ }), "Order #1043");
    c.screen("receipt");
    const print = page.getByRole("button", { name: "Print", exact: true });
    // The button says what it does at every width; the paper width is in its description.
    if (!BASELINE) {
      const shown = await print.evaluate((el) => {
        const copy = el.cloneNode(true) as HTMLElement;
        if (getComputedStyle(el.querySelector("span span") ?? el).position === "absolute") copy.querySelectorAll("span span").forEach((hidden) => hidden.remove());
        return copy.textContent?.trim();
      });
      expect(shown).toBe(size === "phone" ? "Print" : "Print · 80 mm");
      await expect(print).toHaveAccessibleDescription("Prints 80 mm wide, as long as the receipt.");
    }
    await c.tap(print, "Print");
    await expect(page.locator("body")).toHaveAttribute("data-printed", "1");
    c.expect({ ipad: { screens: 3, taps: 4, typed: 0, scrollPx: 0 }, phone: { screens: 3, taps: 4, typed: 0, scrollPx: 0 } });
    // Reprinting records nothing.
    expect(await tenders(page)).toHaveLength(paid);
  });
});

/*
 * The split's change is a calculator value: it shows only for a valid split, a chosen note goes
 * when its part leaves Cash or stops covering it, and the notes fit at 320 px with 200% text.
 */
test.describe("split change rules", () => {
  test.use({ viewport: VIEWPORTS.ipad, hasTouch: true });
  const change = (panel: Locator, part: number) => panel.getByTestId(`split-change-${part}`);
  async function split(page: Page) {
    await open(page, "/tests/browser/staff-roles.html?role=cashier&scenario=spa");
    const panel = page.getByRole("complementary", { name: "Order", exact: true });
    await panel.getByRole("button", { name: "Split payment", exact: true }).click();
    return panel;
  }

  test("an over-covering cash part shows no change", async ({ page }) => {
    const panel = await split(page);
    await panel.getByLabel("Payment 1 amount").fill("1300");
    await panel.getByRole("group", { name: "Notes handed over for payment 1" }).getByRole("button", { name: "฿1,500", exact: true }).click();
    await expect(panel.getByTestId("split-remaining")).toHaveText("Over by ฿100");
    await expect(panel.getByRole("button", { name: "Confirm split" })).toBeDisabled();
    await expect(change(panel, 1)).toHaveText("");
  });

  test("a cash remainder shows change only once every earlier part has an amount", async ({ page }) => {
    const panel = await split(page);
    await panel.getByRole("radiogroup", { name: "Payment 1 method" }).getByRole("radio", { name: "Card", exact: true }).click();
    await panel.getByRole("radiogroup", { name: "Payment 2 method" }).getByRole("radio", { name: "Cash", exact: true }).click();
    await panel.getByRole("group", { name: "Notes handed over for payment 2" }).getByRole("button", { name: "฿1,500", exact: true }).click();
    await expect(change(panel, 2)).toHaveText("");
    await panel.getByLabel("Payment 1 amount").fill("200");
    // The remainder changed from ฿1,200 to ฿1,000: the note picked for ฿1,200 is dropped.
    const notes = panel.getByRole("group", { name: "Notes handed over for payment 2" });
    await expect(notes.getByRole("button", { pressed: true })).toHaveCount(0);
    await expect(change(panel, 2)).toHaveText("");
    await notes.getByRole("button", { name: "฿1,500", exact: true }).click();
    await expect(change(panel, 2)).toHaveText("Give change ฿500 (not printed on receipt)");
  });

  test("after the cutover starts, change follows only the split that is saved", async ({ page, context }) => {
    await page.goto("/tests/browser/pay-desk.html?mode=direct");
    await page.locator("[data-fixture-ready]").waitFor();
    // The owner's cutover has started (a pause, lifted): each split is saved before it can be confirmed.
    const settings = (patch: object) => page.evaluate((p) => (window as unknown as { payDesk: { setCommerceSettings(p: object): Promise<void> } }).payDesk.setCommerceSettings(p), patch);
    await settings({ paused: true });
    await settings({ paused: false });
    const panel = page.getByRole("complementary", { name: "Order", exact: true });
    await panel.getByRole("button", { name: "Split payment", exact: true }).click();
    await panel.getByLabel("Payment 1 amount").fill("700");
    await expect(panel.getByTestId("instruction-saving")).toHaveCount(0);
    const notes = panel.getByRole("group", { name: "Notes handed over for payment 1" });
    await notes.getByRole("button", { name: "฿1,000", exact: true }).click();
    await expect(change(panel, 1)).toHaveText("Give change ฿300 (not printed on receipt)");
    // The edit to ฿800 can't be saved: Confirm is off, and so is the change.
    await context.setOffline(true);
    await panel.getByLabel("Payment 1 amount").fill("800");
    await expect(panel.getByTestId("instruction-unsaved")).toBeVisible();
    await expect(panel.getByRole("button", { name: "Confirm ฿800 cash + ฿400 PromptPay" })).toBeDisabled();
    await expect(change(panel, 1)).toHaveText("");
    await expect(notes.getByRole("button", { pressed: true })).toHaveCount(0);
    // Saved on the retry: the change is for what Confirm sends.
    await context.setOffline(false);
    await panel.getByRole("button", { name: "Try again" }).click();
    await expect(panel.getByTestId("instruction-unsaved")).toHaveCount(0);
    await notes.getByRole("button", { name: "฿1,000", exact: true }).click();
    await expect(change(panel, 1)).toHaveText("Give change ฿200 (not printed on receipt)");
    await panel.getByRole("button", { name: "Confirm ฿800 cash + ฿400 PromptPay" }).click();
    await expect(page.getByTestId("receipt-screen")).toBeVisible();
    const rows = await page.evaluate(() => (window as unknown as { payDesk: { fixtureRows(t: string): Promise<{ method: string; amount: number }[]> } }).payDesk.fixtureRows("orderPayments"));
    expect(rows.map(({ method, amount }) => ({ method, amount }))).toEqual([{ method: "cash", amount: 80_000 }, { method: "promptpay", amount: 40_000 }]);
  });

  test("leaving Cash, or a larger amount, drops the chosen note", async ({ page }) => {
    const panel = await split(page);
    const notes = panel.getByRole("group", { name: "Notes handed over for payment 1" });
    await panel.getByLabel("Payment 1 amount").fill("700");
    await notes.getByRole("button", { name: "฿1,000", exact: true }).click();
    await expect(change(panel, 1)).toContainText("฿300");
    const method = panel.getByRole("radiogroup", { name: "Payment 1 method" });
    await method.getByRole("radio", { name: "Card", exact: true }).click();
    await method.getByRole("radio", { name: "Cash", exact: true }).click();
    await expect(notes.getByRole("button", { pressed: true })).toHaveCount(0);
    await expect(change(panel, 1)).toHaveText("");
    // ฿1,000 again, then a ฿1,100 part: the note no longer covers it, and stays unpicked after.
    await notes.getByRole("button", { name: "฿1,000", exact: true }).click();
    await panel.getByLabel("Payment 1 amount").fill("1100");
    await panel.getByLabel("Payment 1 amount").fill("700");
    await expect(notes.getByRole("button", { pressed: true })).toHaveCount(0);
    await expect(change(panel, 1)).toHaveText("");
  });

  test("the change region is mounted before its first value, and notes wrap at 320 px with 200% text", async ({ page }) => {
    await page.setViewportSize({ width: 320, height: 640 });
    await open(page, "/tests/browser/staff-roles.html?role=cashier&scenario=spa");
    await page.addStyleTag({ content: "html { font-size: 200% !important; }" });
    await page.getByRole("button", { name: /open the order/ }).click();
    const panel = page.getByRole("dialog");
    await panel.getByRole("button", { name: "Split payment", exact: true }).click();
    await panel.getByLabel("Payment 1 amount").fill("700");
    const notes = panel.getByRole("group", { name: "Notes handed over for payment 1" });
    const part = panel.locator("li").filter({ has: page.getByRole("group", { name: "Notes handed over for payment 1" }) });
    const edge = (await part.boundingBox())!;
    for (const note of await notes.getByRole("button").all()) {
      const box = (await note.boundingBox())!;
      expect.soft(box.x + box.width, "note inside its part").toBeLessThanOrEqual(edge.x + edge.width + 0.5);
    }
    const status = change(panel, 1);
    expect(await status.evaluate((el) => getComputedStyle(el).display)).not.toBe("none");
    await notes.getByRole("button", { name: "฿1,000", exact: true }).click();
    await expect(status).toHaveText("Give change ฿300 (not printed on receipt)");
  });
});

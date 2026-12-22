import { expect, test, type Page } from "@playwright/test";
import { STOCKTAKE_ITEMS } from "../support/stock-catalogue";
import { readingTheSheet } from "./helpers/opened-sheet";

/*
 * Stock › Counts: the phone count sheet at 380 px. Every target 44 × 44 px, no sideways scroll, a total
 * typed on the keyboard saves (Enter moves on), a blind round shows no system number, and the send bar
 * stays inside the page column (so on a wide screen it never covers the admin sidebar).
 */

test.use({ viewport: { width: 380, height: 780 }, hasTouch: true, isMobile: true });

async function open(page: Page, query = "") {
  await page.goto(`/tests/browser/stock-count-sheet.html?path=/admin/stock/counts/fxsession${query}`);
  await page.locator("[data-fixture-ready]").waitFor();
  await expect(page.getByRole("heading", { name: "Count · Koh Samui" })).toBeVisible();
}

/** Visible controls in `scope` narrower or shorter than 44 px (a 0.5 px rounding allowance). */
const smallTargets = (page: Page, scope: string) => page.evaluate((selector) => [...document.querySelectorAll<HTMLElement>(
  `${selector} button, ${selector} a[href], ${selector} input:not([type="hidden"])`,
)]
  .filter((el) => { const box = el.getBoundingClientRect(); return box.width > 0 && box.height > 0 && getComputedStyle(el).visibility !== "hidden"; })
  .filter((el) => { const box = el.getBoundingClientRect(); return box.width < 43.5 || box.height < 43.5; })
  .map((el) => `${el.getAttribute("aria-label") ?? el.textContent?.trim()} ${Math.round(el.getBoundingClientRect().width)}×${Math.round(el.getBoundingClientRect().height)}`), scope);

const overflowX = (page: Page) => page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
const saves = (page: Page) => page.evaluate(() => (window as unknown as { countSaves: { lineId: string; quantity: number }[] }).countSaves);

test("fits a phone: 44 px targets and no sideways scroll", async ({ page }) => {
  await open(page);
  expect(await overflowX(page), "sideways scroll").toBeLessThanOrEqual(0);
  expect(await smallTargets(page, '[data-testid="count-sheet"]'), "targets under 44 × 44 px").toEqual([]);
  await expect(page.getByText("Not counted · new stock")).toBeVisible();
  await expect(page.getByText("New stock arrived after the count started: 1 not counted yet.", { exact: false })).toBeVisible();

  await page.getByRole("button", { name: /Vitamin C serum 30 ml/ }).click();
  const lots = page.getByTestId("count-lots");
  await expect(lots).toBeVisible();
  expect(await smallTargets(page, '[role="dialog"]'), "lot screen targets under 44 × 44 px").toEqual([]);
  expect(await overflowX(page), "lot screen sideways scroll").toBeLessThanOrEqual(0);
});

test("saves a total typed on the keyboard; Enter moves to the next box", async ({ page }) => {
  await open(page);
  const robe = page.getByRole("textbox", { name: "Count of Spa robe · White / M" });
  const oil = page.getByRole("textbox", { name: "Count of Lemongrass massage oil 250 ml" });
  await robe.click();
  await page.keyboard.type("12");
  await page.keyboard.press("Enter");
  await expect(oil).toBeFocused();
  await expect.poll(() => saves(page)).toEqual([expect.objectContaining({ lineId: "fxline-robe", quantity: 12 })]);
  await expect(page.getByTestId("count-save-status")).toHaveText(/^Saved \d{2}:\d{2}$/);

  // No Enter: the total saves about a second after the last key.
  await page.keyboard.type("0");
  await expect.poll(() => saves(page), { timeout: 3000 }).toHaveLength(2);
  expect((await saves(page))[1]).toMatchObject({ lineId: "fxline-oil", quantity: 0 });
  await expect(page.getByTestId("count-progress")).toHaveText("2 of 5 counted · 40%");
  await expect(robe).toHaveValue("12");
});

test("Next sits above the phone's keyboard and moves on with it open", async ({ page }) => {
  // Chromium has no on-screen keyboard: the visual viewport says one covers the lowest 300 px, as a phone's does.
  await page.addInitScript(() => {
    const viewport = Object.assign(new EventTarget(), { offsetTop: 0, offsetLeft: 0, scale: 1, width: 380, height: 480 });
    Object.defineProperty(window, "visualViewport", { value: viewport });
  });
  await open(page);
  const robe = page.getByRole("textbox", { name: "Count of Spa robe · White / M" });
  const oil = page.getByRole("textbox", { name: "Count of Lemongrass massage oil 250 ml" });
  const toner = page.getByRole("textbox", { name: "Count of Rose water toner 100 ml" });
  const bar = page.getByTestId("count-next-bar");
  await expect(bar).toHaveCount(0);
  await robe.tap();
  await page.keyboard.type("12");
  await expect(bar).toBeVisible();
  const place = (await bar.boundingBox())!;
  expect(Math.round(place.y + place.height), "its foot is on the keyboard").toBe(480);
  expect(await smallTargets(page, '[data-testid="count-next-bar"]')).toEqual([]);
  expect(await page.evaluate(() => [500, 640, 770].map((y) => Boolean(document.elementFromPoint(320, y)?.closest('[data-testid="count-next-bar"]')))),
    "nothing of the page to tap between the bar and the keys").toEqual([true, true, true]);

  await bar.getByRole("button", { name: "Next" }).tap();
  await expect(oil).toBeFocused();
  await expect.poll(() => saves(page)).toEqual([expect.objectContaining({ lineId: "fxline-robe", quantity: 12 })]);
  await bar.getByRole("button", { name: "Next" }).tap();
  // The serum is counted lot by lot on its own screen, so the next box is the toner's.
  await expect(toner).toBeFocused();
  // The last box of a short page: the page makes room to bring it up, and scrolls there smoothly.
  await expect.poll(async () => { const box = (await toner.boundingBox())!; return box.y + box.height; }, { message: "the box is clear of the bar" }).toBeLessThanOrEqual(place.y);
  await bar.getByRole("button", { name: "Done" }).tap();
  await expect(toner).not.toBeFocused();
  await expect(bar).toHaveCount(0);

  // The lot screen is a dialog with a bar of its own: a tap on it doesn't close the screen.
  await page.getByRole("button", { name: /Vitamin C serum 30 ml/ }).tap();
  await page.getByRole("textbox", { name: "Count of Vitamin C serum 30 ml · L-0412" }).tap();
  await expect(bar).toHaveCount(1);
  await bar.getByRole("button", { name: "Next" }).tap();
  await expect(page.getByRole("textbox", { name: "Count of Vitamin C serum 30 ml · L-0440" })).toBeFocused();
  await expect(page.getByTestId("count-lots")).toBeVisible();
});

/* 100 items on the app's own server functions, paged 25 at a time as Convex does (stock-fixture.tsx). */
test("a whole stocktake: 100 counts typed with Enter, no Load more, one reason, approved by the owner", async ({ page }) => {
  test.setTimeout(150_000);
  const shelf = new Map(STOCKTAKE_ITEMS.map((item) => [`Count of ${item.product} · ${item.label}`, item.open!]));
  await page.goto("/tests/browser/stock.html?path=/admin/stock/counts&as=lead&scenario=stocktake");
  await page.locator("[data-signed-in=lead]").waitFor({ timeout: 60_000 });
  let taps = 0;
  const tap = async (target: ReturnType<Page["getByRole"]>) => { await target.tap(); taps += 1; };
  await tap(page.getByRole("button", { name: "Start a count" }).first());
  await readingTheSheet(page.getByRole("button", { name: "Start count", exact: true }));
  await tap(page.getByRole("button", { name: "Start count", exact: true }));
  await expect(page.getByText("0 of 100 counted")).toBeVisible();

  const boxes = page.locator("input[data-count-entry]");
  await expect(boxes.first()).toBeVisible();
  const active = () => page.evaluate(() => {
    const box = document.activeElement as HTMLInputElement;
    return { label: box.getAttribute("aria-label") ?? "", top: box.getBoundingClientRect().top + window.scrollY, loaded: document.querySelectorAll("input[data-count-entry]").length };
  });
  await tap(boxes.first());
  const counted = new Set<string>();
  let pagesArrived = 0;
  for (let index = 0; index < 100; index += 1) {
    // The next box takes the focus on Enter, or as soon as its page has arrived.
    await expect.poll(async () => counted.has((await active()).label)).toBe(false);
    const { label, loaded, top } = await active();
    const onShelf = shelf.get(label);
    expect(onShelf, label).toBeDefined();
    await page.keyboard.type(String(index < 5 ? onShelf! - 1 : onShelf!));
    const now = await active();
    expect(now.label, "the box keeps the focus while items arrive").toBe(label);
    if (now.loaded > loaded) {
      pagesArrived += 1;
      expect(now.top, "and stays where it is").toBeCloseTo(top, 0);
    }
    counted.add(label);
    await page.keyboard.press("Enter");
  }
  expect(counted.size).toBe(100);
  test.info().annotations.push({ type: "pages that arrived while typing", description: String(pagesArrived) });
  await expect(page.getByTestId("count-progress")).toHaveText("100 of 100 counted · 100%", { timeout: 20_000 });
  await tap(page.getByRole("button", { name: "Review and send" }));
  await readingTheSheet(page.getByRole("dialog").getByRole("button", { name: "Send for review" }));
  await tap(page.getByRole("dialog").getByRole("button", { name: "Send for review" }));
  // Four eyes: the lead who counted sees the review, but someone else approves it.
  await expect(page.getByText("so another lead must approve it.")).toBeVisible({ timeout: 20_000 });

  await page.evaluate(() => (window as unknown as { stockFixture: { as: (person: string, href: string) => void } }).stockFixture.as("owner", "/admin/stock/counts"));
  await page.locator("[data-signed-in=owner]").waitFor();
  await tap(page.getByTestId("count-card-approve").getByRole("link", { name: "Review" }));
  await expect(page.getByTestId("count-bulk-reasons")).toContainText("One reason for all 5 lines without one");
  await tap(page.getByTestId("count-bulk-reasons").getByRole("button", { name: "Damaged / lost" }));
  await tap(page.getByTestId("count-review-bar").getByRole("button", { name: "Approve and adjust stock" }));
  await readingTheSheet(page.getByRole("dialog").getByRole("button", { name: "Approve and adjust stock" }));
  await tap(page.getByRole("dialog").getByRole("button", { name: "Approve and adjust stock" }));
  await expect(page.locator("main")).toContainText("5 lines adjusted · 95 matched.", { timeout: 20_000 });
  expect(taps, "taps from the Counts page, the first box included").toBe(9);
});

test("a blind round shows no system number or All lots match", async ({ page }) => {
  await open(page);
  expect(await page.locator("body").innerText()).not.toMatch(/System \d/);
  await page.getByRole("button", { name: /Vitamin C serum 30 ml/ }).click();
  await expect(page.getByTestId("count-lots")).toBeVisible();
  await expect(page.getByRole("button", { name: "All lots match the system" })).toHaveCount(0);
  expect(await page.locator("body").innerText()).not.toMatch(/System \d/);
});

test("an open round shows stock now and saves All lots match as matching the system", async ({ page }) => {
  await open(page, "&open");
  await expect(page.getByText("System 12")).toBeVisible();
  // The oil sold one since the start: System shows 6, not the start's 7.
  await expect(page.getByText("System 6")).toBeVisible();
  await expect(page.getByText("System 7")).toHaveCount(0);
  await page.getByRole("button", { name: /Vitamin C serum 30 ml/ }).click();
  await readingTheSheet(page.getByRole("button", { name: "All lots match the system" }));
  await page.getByRole("button", { name: "All lots match the system" }).click();
  await expect(page.getByRole("textbox", { name: "Count of Vitamin C serum 30 ml · L-0412" })).toHaveValue("2");
  await expect(page.getByRole("textbox", { name: "Count of Vitamin C serum 30 ml · L-0440" })).toHaveValue("9");
  await expect.poll(() => saves(page), { timeout: 3000 }).toEqual([
    expect.objectContaining({ lineId: "fxline-serum-1", matchSystem: true }), expect.objectContaining({ lineId: "fxline-serum-2", matchSystem: true }),
  ]);
});

test("keeps counts typed offline on the phone after the page closes, and sends each once when back online", async ({ page, context }) => {
  await open(page);
  await context.setOffline(true);
  await expect(page.getByText("No connection. Counts you enter are kept on this phone, even if you leave. They send when you're back online with this count open.")).toBeVisible();
  await page.getByRole("textbox", { name: "Count of Spa robe · White / M" }).fill("12");
  await page.getByRole("textbox", { name: "Count of Lemongrass massage oil 250 ml" }).fill("5");
  await expect(page.getByText("No connection. 2 counts are kept on this phone, even if you leave. They send when you're back online with this count open.")).toBeVisible();
  await expect(page.getByTestId("count-row-waiting")).toHaveCount(2);
  await expect(page.getByTestId("count-save-status")).toHaveText("Offline · 2 waiting to send");
  await expect(page.getByRole("button", { name: "Review and send" })).toBeDisabled();
  await expect(page.getByText("Connect to send your counts first.")).toBeVisible();
  // Well past the autosave pause, nothing has gone out.
  await page.waitForTimeout(1500);
  expect(await page.evaluate(() => (window as unknown as { countSent: unknown[] }).countSent)).toEqual([]);
  const keys = await page.evaluate(() => Object.entries(localStorage).filter(([key]) => key.startsWith("stock.countOutbox:"))
    .flatMap(([, value]) => (JSON.parse(value) as { entries: { key: string }[] }).entries.map((entry) => entry.key)));
  expect(keys).toHaveLength(2);

  // The page goes away with no signal and opens again once the phone is back online: that is the reload a
  // phone can do, since a page can't load offline (page.reload() fails with ERR_INTERNET_DISCONNECTED).
  await page.close();
  await context.setOffline(false);
  const again = await context.newPage();
  await open(again);
  // This page opened online, so it says plainly how many of the kept counts went in.
  await expect(again.getByTestId("toast")).toHaveText("2 counts sent");
  await expect(again.getByTestId("count-progress")).toHaveText("2 of 5 counted · 40%");
  await expect(again.getByRole("textbox", { name: "Count of Spa robe · White / M" })).toHaveValue("12");
  expect(await saves(again)).toEqual([
    expect.objectContaining({ lineId: "fxline-robe", quantity: 12, clientKey: keys[0] }),
    expect.objectContaining({ lineId: "fxline-oil", quantity: 5, clientKey: keys[1] }),
  ]);
  // Nothing is left on the phone; the open sheet keeps only its claim on the round.
  expect(await again.evaluate(() => Object.entries(localStorage).filter(([key]) => key.startsWith("stock.countOutbox:"))
    .flatMap(([, value]) => (JSON.parse(value) as { entries: unknown[] }).entries))).toEqual([]);
  await expect(again.getByRole("button", { name: "Review and send" })).toBeEnabled();
});

test("keeps one sheet per round on the phone: another tab says so, and Use it here brings the count there", async ({ page, context }) => {
  await open(page);
  const other = await context.newPage();
  await other.goto("/tests/browser/stock-count-sheet.html?path=/admin/stock/counts/fxsession");
  await other.locator("[data-fixture-ready]").waitFor();
  await expect(other.getByTestId("count-elsewhere")).toContainText("This count is open in another tab.");
  await expect(other.getByRole("textbox", { name: "Count of Spa robe · White / M" })).toHaveCount(0);
  expect(await smallTargets(other, '[data-testid="count-elsewhere"]')).toEqual([]);
  expect(await overflowX(other)).toBe(0);

  await other.getByRole("button", { name: "Use it here" }).click();
  await expect(other.getByRole("heading", { name: "Count · Koh Samui" })).toBeVisible();
  await expect(page.getByTestId("count-elsewhere")).toContainText("This count is open in another tab.");
  await other.getByRole("textbox", { name: "Count of Spa robe · White / M" }).fill("3");
  await expect.poll(() => saves(other)).toEqual([expect.objectContaining({ lineId: "fxline-robe", quantity: 3 })]);
  // The tab that lost the count sent nothing.
  expect(await page.evaluate(() => (window as unknown as { countSent: unknown[] }).countSent)).toEqual([]);
});

/** How far the send bar reaches past the count sheet's column, left and right (0 = inside it). */
const sendBarOverhang = (page: Page) => page.evaluate(() => {
  const sheet = document.querySelector('[data-testid="count-sheet"]')!.getBoundingClientRect();
  const bar = document.querySelector('[data-testid="count-send-bar"]')!.getBoundingClientRect();
  return { left: Math.max(0, sheet.left - bar.left), right: Math.max(0, bar.right - sheet.right) };
});

test("keeps the send bar inside the page column on a phone", async ({ page }) => {
  await open(page);
  await expect(page.getByRole("button", { name: "Review and send" })).toBeVisible();
  expect(await sendBarOverhang(page)).toEqual({ left: 0, right: 0 });
});

test.describe("on a wide screen", () => {
  test.use({ viewport: { width: 1440, height: 900 }, hasTouch: false, isMobile: false });

  test("keeps the send bar inside the page column, clear of a sidebar", async ({ page }) => {
    await open(page);
    await expect(page.getByRole("button", { name: "Review and send" })).toBeVisible();
    expect(await sendBarOverhang(page)).toEqual({ left: 0, right: 0 });
  });
});

/** A phone's keyboard over the lowest 300 px, which Chromium doesn't have. */
const withKeyboard = (page: Page) => page.addInitScript(() => {
  const viewport = Object.assign(new EventTarget(), { offsetTop: 0, offsetLeft: 0, scale: 1, width: 380, height: 480 });
  Object.defineProperty(window, "visualViewport", { value: viewport });
});

/*
 * A count of 100 items, with 12 typed in the last box on screen and Next tapped while the second page is held back, as
 * on a slow or lost connection (stock-fixture.tsx answers over HTTP). `release` lets the page through, or fails it.
 */
async function nextOnHeldPage(page: Page) {
  await withKeyboard(page);
  let resolve: (how: "pass" | "fail") => void = () => {};
  let held: Promise<"pass" | "fail"> | null = new Promise((done) => { resolve = done; });
  const quantities: number[] = [];
  await page.route("**/__checkout-fixture", async (route) => {
    const body = route.request().postData() ?? "";
    if (body.includes("stockCount:saveCounts")) {
      for (const match of body.matchAll(/"quantity":(\d+)/g)) quantities.push(Number(match[1]));
    }
    if (held && body.includes("stockCount:countLines") && /"cursor":"/.test(body) && await held === "fail") {
      return route.fulfill({ status: 500, contentType: "application/json", body: JSON.stringify({ message: "Server Error" }) });
    }
    await route.continue();
  });
  await page.goto("/tests/browser/stock.html?path=/admin/stock/counts&as=lead&scenario=stocktake");
  await page.locator("[data-signed-in=lead]").waitFor({ timeout: 60_000 });
  await page.getByRole("button", { name: "Start a count" }).first().tap();
  await readingTheSheet(page.getByRole("button", { name: "Start count", exact: true }));
  await page.getByRole("button", { name: "Start count", exact: true }).tap();
  const boxes = page.locator("input[data-count-entry]");
  await expect(boxes.first()).toBeVisible({ timeout: 30_000 });
  const loaded = await boxes.count();
  const last = boxes.nth(loaded - 1);
  await last.tap();
  await page.keyboard.type("12");
  await page.getByTestId("count-next-bar").getByRole("button", { name: "Next" }).tap();
  await expect(last).toHaveJSProperty("readOnly", true);
  return {
    last, next: boxes.nth(loaded), quantities,
    release(how: "pass" | "fail") {
      resolve(how);
      held = null;
    },
  };
}

test("Next and Enter past the last loaded item never put a digit on the item left behind", async ({ page }) => {
  test.setTimeout(150_000);
  const { last, next, quantities, release } = await nextOnHeldPage(page);
  await page.keyboard.type("7");
  await page.keyboard.press("Enter");
  await page.keyboard.type("7");
  await expect(last).toHaveValue("12");
  await expect(last).toBeFocused();
  await expect(page.getByTestId("count-next-wait")).toHaveText("Next items not loaded yet.", { timeout: 15_000 });
  release("pass");
  await expect(next).toBeVisible({ timeout: 20_000 });
  await expect(page.getByTestId("count-next-wait")).toHaveCount(0);
  // Keys were pressed meanwhile: the next move is the person's, so no half of a number goes on to the next item.
  await expect(last).toBeFocused();
  await page.keyboard.type("7");
  await expect(last).toHaveValue("12");
  await expect(next).toHaveValue("");
  await page.getByTestId("count-next-bar").getByRole("button", { name: "Next" }).tap();
  await expect(next).toBeFocused();
  await expect(last).toHaveJSProperty("readOnly", false);
  await expect.poll(() => quantities).toEqual([12]);
});

/** Until the page's own smooth scroll to the box has ended: a box measured on the way is not where the finger finds it. */
const atRest = (page: Page) => page.evaluate(() => new Promise<void>((done) => {
  let was = window.scrollY;
  let still = 0;
  const frame = () => {
    still = window.scrollY === was ? still + 1 : 0;
    was = window.scrollY;
    if (still < 10) requestAnimationFrame(frame);
    else done();
  };
  requestAnimationFrame(frame);
}));

/**
 * Keeps every scroll, touch and focus event from here on, each with where the page was, and every scrollIntoView: what
 * tells a finger that moved nothing from a page that scrolled and was put back. `start` is where the finger lands.
 */
const watchScrolling = (page: Page, start: { x: number; y: number }) => page.evaluate(({ x, y }) => {
  const trail: string[] = [];
  Object.assign(window, { scrollTrail: trail });
  const root = document.scrollingElement!;
  const note = (what: string) => trail.push(`${Math.round(performance.now())} ms: ${what}; scrollY ${Math.round(window.scrollY)}, scrollTop ${Math.round(root.scrollTop)} of ${root.scrollHeight - window.innerHeight}`);
  for (const type of ["scroll", "scrollend", "touchstart", "touchmove", "touchend", "touchcancel", "pointercancel", "focusin", "focusout"]) {
    window.addEventListener(type, (event) => note(`${type} ${(event.target as Node).nodeName}`), { capture: true, passive: true });
  }
  const scrollIntoView = Element.prototype.scrollIntoView;
  Element.prototype.scrollIntoView = function (options) { note("scrollIntoView"); scrollIntoView.call(this, options); };
  const under = document.elementFromPoint(x, y);
  note(`finger lands at ${x},${y} on ${under?.nodeName} ${under?.getAttribute("aria-label") ?? ""}`);
}, start);
const scrollTrail = (page: Page) => page.evaluate(() => (window as unknown as { scrollTrail: string[] }).scrollTrail.join("\n"));

test("a finger that scrolls from the box left behind doesn't give it back", async ({ page }) => {
  test.setTimeout(150_000);
  const { last, next, quantities, release } = await nextOnHeldPage(page);
  await atRest(page);
  const before = (await last.boundingBox())!;
  const start = { x: Math.round(before.x + before.width / 2), y: Math.round(before.y + before.height / 2) };
  await watchScrolling(page, start);
  const touch = await page.context().newCDPSession(page);
  await touch.send("Input.synthesizeScrollGesture", { ...start, yDistance: 200, gestureSourceType: "touch" });
  await expect.poll(async () => (await last.boundingBox())!.y).toBeGreaterThan(before.y + 50).catch(async (error: unknown) => {
    console.log(`The box was at ${before.y}.\n${await scrollTrail(page)}`);
    throw error;
  });
  await expect(last).toHaveJSProperty("readOnly", true);
  await expect(last).toBeFocused();
  release("pass");
  await expect(next).toBeFocused({ timeout: 20_000 });
  await page.keyboard.type("7");
  await expect(last).toHaveValue("12");
  await expect(next).toHaveValue("7");
  await expect.poll(() => quantities).toEqual([12, 7]);
});

test("once the focus has moved on, every way back to the box takes a digit", async ({ page }) => {
  test.setTimeout(150_000);
  const { last, next, quantities, release } = await nextOnHeldPage(page);
  release("pass");
  await expect(next).toBeFocused({ timeout: 20_000 });
  await expect(last).toHaveJSProperty("readOnly", false);
  // A digit goes in at the caret: to the end of what is there first (End does nothing in a box on a Mac).
  const toEnd = async () => { for (let i = 0; i < 4; i += 1) await page.keyboard.press("ArrowRight"); };

  await last.tap();
  await toEnd();
  await page.keyboard.type("7");
  await expect(last).toHaveValue("127");
  await expect.poll(() => quantities.at(-1)).toBe(127);

  await next.tap();
  for (let tabs = 0; tabs < 6 && !await last.evaluate((box) => box === document.activeElement); tabs += 1) await page.keyboard.press("Shift+Tab");
  await expect(last).toBeFocused();
  await toEnd();
  await page.keyboard.type("0");
  await expect(last).toHaveValue("1270");
  await expect.poll(() => quantities.at(-1)).toBe(1270);

  const boxes = page.locator("input[data-count-entry]");
  const above = boxes.nth(await last.evaluate((box) => [...document.querySelectorAll("input[data-count-entry]")].indexOf(box) - 1));
  await above.tap();
  await page.getByTestId("count-next-bar").getByRole("button", { name: "Next" }).tap();
  await expect(last).toBeFocused();
  // Next selects what is there, so a digit types over it, as anywhere else.
  await page.keyboard.type("4");
  await expect(last).toHaveValue("4");
  await expect.poll(() => quantities.at(-1)).toBe(4);
  expect(quantities[0]).toBe(12);
  await expect(next).toHaveValue("");
});

for (const by of ["a tap", "the keyboard"] as const) {
  test(`after a failed page the list's Retry works on the first try, by ${by}`, async ({ page }) => {
    test.setTimeout(150_000);
    const { last, next, quantities, release } = await nextOnHeldPage(page);
    release("fail");
    const retry = page.getByRole("button", { name: "Retry" });
    await expect(retry).toHaveCount(1);
    await expect(last).toBeFocused();
    await page.evaluate(() => (window as unknown as { stockFixture: { refresh(): Promise<void> } }).stockFixture.refresh());
    if (by === "a tap") {
      await retry.tap();
      await expect(next).toBeFocused({ timeout: 20_000 });
    } else {
      for (let tabs = 0; tabs < 6 && !await retry.evaluate((button) => button === document.activeElement); tabs += 1) await page.keyboard.press("Tab");
      await expect(retry).toBeFocused();
      await page.keyboard.press("Enter");
      await expect(next).toBeVisible({ timeout: 20_000 });
    }
    await expect(retry).toHaveCount(0);
    await expect(last).toHaveValue("12");
    await expect(next).toHaveValue("");
    await expect.poll(() => quantities).toEqual([12]);
  });
}

test("at the end of the list the first tap on +, − or Review and send lands", async ({ page }) => {
  await withKeyboard(page);
  await open(page);
  const boxes = page.locator("input[data-count-entry]");
  const last = boxes.last();
  const toEnd = async () => {
    await last.tap();
    await expect(page.getByTestId("count-next-bar")).toBeVisible();
    await page.evaluate(() => window.scrollTo(0, document.documentElement.scrollHeight));
  };
  await toEnd();
  await page.keyboard.type("5");
  await page.getByRole("button", { name: /^One more/ }).last().tap();
  await expect(last).toHaveValue("6");
  await toEnd();
  await page.getByRole("button", { name: /^One less/ }).last().tap();
  await expect(last).toHaveValue("5");
  await toEnd();
  await page.getByRole("button", { name: "Review and send" }).tap();
  await expect(page.getByRole("dialog")).toBeVisible();
});

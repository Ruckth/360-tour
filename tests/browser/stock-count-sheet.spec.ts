import { expect, test, type Page } from "@playwright/test";
import { STOCKTAKE_ITEMS } from "../support/stock-catalogue";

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
  await tap(page.getByRole("dialog").getByRole("button", { name: "Send for review" }));
  // Four eyes: the lead who counted sees the review, but someone else approves it.
  await expect(page.getByText("so another lead must approve it.")).toBeVisible({ timeout: 20_000 });

  await page.evaluate(() => (window as unknown as { stockFixture: { as: (person: string, href: string) => void } }).stockFixture.as("owner", "/admin/stock/counts"));
  await page.locator("[data-signed-in=owner]").waitFor();
  await tap(page.getByTestId("count-card-approve").getByRole("link", { name: "Review" }));
  await expect(page.getByTestId("count-bulk-reasons")).toContainText("One reason for all 5 lines without one");
  await tap(page.getByTestId("count-bulk-reasons").getByRole("button", { name: "Damaged / lost" }));
  await tap(page.getByTestId("count-review-bar").getByRole("button", { name: "Approve and adjust stock" }));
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

/* The second page of 100 items is held back, as on a slow or lost connection (stock-fixture.tsx answers over HTTP). */
test("Next and Enter past the last loaded item never put a digit on the item left behind", async ({ page }) => {
  test.setTimeout(150_000);
  await page.addInitScript(() => {
    const viewport = Object.assign(new EventTarget(), { offsetTop: 0, offsetLeft: 0, scale: 1, width: 380, height: 480 });
    Object.defineProperty(window, "visualViewport", { value: viewport });
  });
  let release = () => {};
  const held = new Promise<void>((resolve) => { release = resolve; });
  const quantities: number[] = [];
  await page.route("**/__checkout-fixture", async (route) => {
    const body = route.request().postData() ?? "";
    if (body.includes("stockCount:saveCounts")) {
      for (const match of body.matchAll(/"quantity":(\d+)/g)) quantities.push(Number(match[1]));
    }
    if (body.includes("stockCount:countLines") && /"cursor":"/.test(body)) await held;
    await route.continue();
  });
  await page.goto("/tests/browser/stock.html?path=/admin/stock/counts&as=lead&scenario=stocktake");
  await page.locator("[data-signed-in=lead]").waitFor({ timeout: 60_000 });
  await page.getByRole("button", { name: "Start a count" }).first().tap();
  await page.getByRole("button", { name: "Start count", exact: true }).tap();
  const boxes = page.locator("input[data-count-entry]");
  await expect(boxes.first()).toBeVisible({ timeout: 30_000 });
  const loaded = await boxes.count();
  const last = boxes.nth(loaded - 1);
  await last.tap();
  await page.keyboard.type("12");
  await page.getByTestId("count-next-bar").getByRole("button", { name: "Next" }).tap();
  await page.keyboard.type("7");
  await page.keyboard.press("Enter");
  await page.keyboard.type("7");
  await expect(last).toHaveValue("12");
  await expect(last).toHaveJSProperty("readOnly", true);
  await expect(last).toBeFocused();
  await expect(page.getByTestId("count-next-wait")).toContainText("Next items not loaded yet.", { timeout: 15_000 });
  await expect(page.getByTestId("count-next-bar").getByRole("button", { name: "Retry" })).toBeVisible();
  release();
  await expect(boxes.nth(loaded)).toBeFocused({ timeout: 20_000 });
  await expect(last).toHaveValue("12");
  await expect(boxes.nth(loaded)).toHaveValue("");
  await expect.poll(() => quantities).toEqual([12]);
});

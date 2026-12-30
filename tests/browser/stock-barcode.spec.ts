import { expect, test, type Locator, type Page } from "@playwright/test";
import type { StockPerson } from "../support/stock-people";

/*
 * Scanning on a phone screen. A handheld scanner is a keyboard that types fast and ends with Enter, so the fake one is
 * real key presses; nothing it types may stay in a quantity box or post anything. The camera is faked: a blank canvas
 * stream and a BarcodeDetector that reads whatever the spec holds up to it.
 */
test.use({ viewport: { width: 390, height: 844 }, hasTouch: true });

const errors: string[] = [];
test.beforeEach(({ page }) => {
  errors.length = 0;
  page.on("pageerror", (error) => errors.push(error.message));
  page.on("console", (message) => { if (message.type() === "error") errors.push(message.text()); });
});
test.afterEach(() => expect(errors).toEqual([]));

/**
 * A whole-branch count of the 100 items, from Counts. The sheet ignores the second tap of a double tap, for a moment
 * that starts when it is on screen, so wait that out from there: its code can load late.
 */
async function startCount(page: Page) {
  await open(page, "/admin/stock/counts", "lead", "stocktake");
  await page.getByRole("button", { name: "Start a count" }).first().tap();
  const start = page.getByRole("button", { name: "Start count", exact: true });
  await expect(start).toBeVisible();
  await page.waitForTimeout(800);
  await start.tap();
  await expect(page.getByText("0 of 100 counted")).toBeVisible();
}

async function open(page: Page, path: string, as: StockPerson = "lead", scenario = "day") {
  await page.goto(`/tests/browser/stock.html?${new URLSearchParams({ path, as, scenario })}`);
  // The first database takes the server a while to seed.
  await page.locator(`[data-signed-in=${as}]`).waitFor({ timeout: 60_000 });
}

/** The handheld scanner: the code as fast key presses, then Enter. A cheap one stops for `stall` ms after `at` characters. */
async function scan(page: Page, code: string, { at = code.length, stall = 0, end = "Enter" } = {}) {
  // Nobody picks up a scanner straight after typing; keys closer together than this are one run.
  await page.waitForTimeout(400);
  await page.keyboard.type(code.slice(0, at), { delay: 5 });
  if (stall) await page.waitForTimeout(stall);
  await page.keyboard.type(code.slice(at), { delay: 5 });
  await page.keyboard.press(end);
}

const sidewaysScroll = (page: Page) => page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
const tapHeight = async (target: Locator) => (await target.boundingBox())!.height;

const BATH_TOWEL = "8850000000024";
const HAND_TOWEL = "8850000000031";

test("count sheet: a scan moves to the item's box and never becomes a count, loaded or not", async ({ page }) => {
  test.setTimeout(120_000);
  await startCount(page);
  const boxes = page.locator("input[data-count-entry]");
  const box = (name: string) => page.getByRole("textbox", { name: `Count of ${name}` });
  const pinned = page.getByTestId("count-pinned").locator("input[data-count-entry]");

  // By its line: a scanned item is pinned above the list, so "the first box" moves.
  const first = page.locator(`input[data-line="${await boxes.first().getAttribute("data-line")}"]`).last();
  await first.tap();
  await page.keyboard.type("7");
  await expect(page.getByText("1 of 100 counted")).toBeVisible();

  // The last item of the round, far past the first page, scanned with the cursor still in the first box.
  await first.tap();
  await scan(page, "8850000100099");
  await expect(pinned).toBeFocused();
  await expect(pinned).toHaveValue("");
  await expect(first).toHaveValue("7");
  await page.keyboard.type("3");
  await expect(pinned).toHaveValue("3");
  await expect(page.getByText("2 of 100 counted")).toBeVisible();

  // Scanning the item already in hand keeps its box, its number untouched.
  await scan(page, "8850000100099");
  await expect(pinned).toBeFocused();
  await expect(pinned).toHaveValue("3");

  // A code nothing has: one line, the number stays, and a stock lead can give it to an item.
  await scan(page, "8859999999999");
  const note = page.getByTestId("count-find");
  await expect(note).toContainText("No item has the code 8859999999999");
  await expect(pinned).toHaveValue("3");
  await expect(first).toHaveValue("7");
  const add = note.getByRole("button", { name: "Add this barcode to an item" });
  expect(await tapHeight(add)).toBeGreaterThanOrEqual(44);
  // Digits with nothing focused go nowhere.
  await expect(page.locator("input:focus")).toHaveCount(0);
  await add.tap();
  const picker = page.getByRole("dialog", { name: "Add this barcode to an item" });
  await picker.getByRole("textbox").or(picker.getByRole("searchbox")).first().fill("Bath towel White");
  // The list is drawn again when the search is answered, and a tap in that moment is lost.
  await expect.poll(() => page.evaluate(() => window.fixtureReads.some((read) => read.name === "commerce/stock:listBalances" && read.args.search && read.answered))).toBe(true);
  await picker.getByRole("button", { name: /Bath towel.*White/ }).first().tap();
  const confirm = page.getByTestId("add-barcode");
  await expect(confirm).toContainText("8850000100000");
  await page.waitForTimeout(800);
  await confirm.getByRole("button", { name: "Replace 8850000100000 with 8859999999999" }).tap();
  // Looked up again: it is the first item's now.
  await expect(pinned).toHaveAccessibleName("Count of Bath towel · White");
  await expect(box("Bath towel · White").first()).toHaveValue("7");

  // After the save delay, still two counts: none of the codes was kept as one.
  await page.waitForTimeout(1500);
  await expect(page.getByText("2 of 100 counted")).toBeVisible();
  expect(await sidewaysScroll(page)).toBeLessThanOrEqual(0);
});

test("count sheet: typing by hand in the find box finds the item too", async ({ page }) => {
  await startCount(page);
  const find = page.getByRole("searchbox", { name: "Find or scan" });
  await find.tap();
  await page.keyboard.type("LIN-02-3", { delay: 120 });
  await page.keyboard.press("Enter");
  const pinned = page.getByTestId("count-pinned").locator("input[data-count-entry]");
  await expect(pinned).toBeFocused();
  await expect(pinned).toHaveAccessibleName("Count of Hand towel · Grey");
});

test("Count mode: a scan goes to the item without keeping digits or showing what a blind count expects", async ({ page }) => {
  await open(page, "/admin/stock/balances?view=recount", "receiver");
  await page.getByRole("button", { name: "Count mode" }).tap();
  const mode = page.getByRole("dialog", { name: /^Count mode/ });
  const field = mode.getByRole("textbox", { name: "Shelf count" });
  await expect(field).toBeFocused();
  // Recount items open blind: nothing is expected until a counted item is left.
  await expect(mode.getByRole("button", { name: "Blind count" })).toHaveAttribute("aria-pressed", "true");
  await page.keyboard.type("5");
  const name = async () => (await mode.locator("p.text-xl").textContent())!;
  await expect.poll(name).toBe("Coconut water");

  await scan(page, "8850000000079");
  await expect.poll(name).toContain("sunscreen");
  // The box is named after the item, and the item found is said aloud too.
  await expect(field).toHaveAccessibleName(/^Shelf count ?: .*sunscreen/i);
  await expect(mode.locator("p[aria-live=polite]").filter({ hasText: /^Found .*sunscreen/i })).toHaveCount(1);
  await expect(field).toBeFocused();
  await expect(field).toHaveValue("");
  await expect(mode).not.toContainText("Expected on shelf");
  await page.keyboard.type("9");
  await expect(field).toHaveValue("9");

  // Back to the first item by its own barcode: what was typed is what it holds.
  await scan(page, "8850000000062");
  await expect.poll(name).toBe("Coconut water");
  await expect(field).toHaveValue("5");
  await expect(mode).not.toContainText("Expected on shelf");

  // An item that isn't in this count is named in one line, and not added.
  await scan(page, BATH_TOWEL);
  await expect(mode.getByTestId("count-mode-scan")).toContainText("Bath towel · White isn't in this count.");
  await expect(mode.getByRole("heading")).toContainText("of 4");
  await scan(page, "8859999999999");
  await expect(mode.getByTestId("count-mode-scan")).toContainText("No item has the code 8859999999999.");
  await field.tap();
  await expect(field).toHaveValue("5");
  expect(await sidewaysScroll(page)).toBeLessThanOrEqual(0);
});

test("Balances: a scan filters the list and opens the item's count, empty and unposted", async ({ page }) => {
  await open(page, "/admin/stock/balances", "receiver");
  await expect(page.getByRole("row").filter({ hasText: "LIN-TWB-WHI" })).toBeVisible();
  await scan(page, BATH_TOWEL);
  const sheet = page.getByRole("dialog");
  const count = sheet.locator("[id^=count-qty-]");
  await expect(count).toHaveCount(1);
  await expect(count).toBeFocused();
  await expect(count).toHaveValue("");
  await expect(sheet).toContainText("Bath towel");
  // A scan into the open sheet's box leaves it as it was and posts nothing.
  await page.keyboard.type("12");
  await scan(page, HAND_TOWEL);
  await expect(count).toHaveValue("12");
  await page.waitForTimeout(600);
  await expect(sheet).toBeVisible();
  await expect(page.getByTestId("toast").filter({ hasText: "counted" })).toHaveCount(0);
});

/** Slows the code lookup, so a tap lands while it is still out. */
const slowLookups = (page: Page, ms = 2500) => page.route("**/__checkout-fixture", async (route) => {
  if (route.request().postData()?.includes("stockScan")) await new Promise((done) => setTimeout(done, ms));
  await route.continue();
});

/** A scanner with no end key, with the cursor in the search box: fast keys and nothing after them. */
async function typeFast(page: Page, code: string) {
  const find = page.getByRole("searchbox", { name: "Search catalog by name or SKU" });
  await find.tap();
  await find.pressSequentially(code);
  return find;
}

const ROW_ACTIONS = [
  { name: "Count", opens: /count/i, tap: async (page: Page, row: Locator) => row.getByRole("button", { name: "Count", exact: true }).tap({ timeout: 1000 }) },
  { name: "Write off", opens: /^Write off/, tap: async (page: Page, row: Locator) => row.getByRole("button", { name: "Write off", exact: true }).tap({ timeout: 1000 }) },
  {
    name: "⋯ then Receive", opens: /receive/i,
    tap: async (page: Page, row: Locator) => {
      await row.getByRole("button", { name: /^More actions for Bath towel/ }).tap({ timeout: 1000 });
      await page.getByRole("menuitem", { name: "Receive" }).tap({ timeout: 1000 });
    },
  },
];

// The first tap comes before the run is over (300 ms), or after it with the lookup still out.
for (const [when, wait] of [["at once", 0], ["while the code is looked up", 800]] as const) {
  for (const action of ROW_ACTIONS) {
    test(`Balances: a SKU typed fast, then ${action.name} ${when}, opens at the first tap`, async ({ page }) => {
      await open(page, "/admin/stock/balances", "owner");
      const row = page.getByRole("row").filter({ hasText: "LIN-TWB-WHI" });
      await expect(row).toBeVisible();
      await slowLookups(page);
      const find = await typeFast(page, "LIN-TWB-WHI");
      await page.waitForTimeout(wait);
      // Any search redraws the rows 200 ms after its last letter: a tap in that moment lands on nothing, and a
      // menu opened before it closes with its row. Tap the rows the search left; its code is still looked up.
      await expect(page.getByRole("row").filter({ hasText: "LIN-TWP-BLU" })).toHaveCount(0);
      await expect(row).toBeVisible();
      await action.tap(page, row);
      const sheet = page.getByRole("dialog", { name: action.opens });
      // Well before the lookup answers, so it is this tap that opened it.
      await expect(sheet).toBeVisible({ timeout: 1500 });
      // The answer comes: it neither closes that nor opens a count over it.
      await page.waitForTimeout(3000);
      await expect(sheet).toBeVisible();
      await expect(page.getByRole("dialog")).toHaveCount(1);
      // Receiving goes to Purchasing; the other two leave the search as it was typed.
      if (action.name === "⋯ then Receive") return;
      await page.keyboard.press("Escape");
      await expect(page.getByRole("dialog")).toHaveCount(0);
      await expect(find).toHaveValue("LIN-TWB-WHI");
    });
  }
}

test("Balances: a code typed fast into the search box is a search, with a barcode or without one", async ({ page }) => {
  await open(page, "/admin/stock/balances", "owner");
  await expect(page.getByRole("row").filter({ hasText: "LIN-TWB-WHI" })).toBeVisible();
  const find = page.getByRole("searchbox", { name: "Search catalog by name or SKU" });
  const note = page.getByText(/No item has the code/);
  // An exact SKU of an item with no barcode, after something typed by hand; then a barcode.
  await find.tap();
  await find.pressSequentially("towel", { delay: 90 });
  for (const [code, sku] of [["LIN-TWP-BLU", "LIN-TWP-BLU"], [BATH_TOWEL, "LIN-TWB-WHI"]]) {
    await page.waitForTimeout(400);
    await find.pressSequentially(code);
    await expect(find).toHaveValue(code);
    await expect(page.getByRole("row").filter({ hasText: sku })).toBeVisible();
    await page.waitForTimeout(1200);
    await expect(note).toHaveCount(0);
    await expect(page.getByRole("dialog")).toHaveCount(0);
    await find.fill("");
  }
  await typeFast(page, "8859999999999");
  await expect(note).toBeVisible();
  // With an end key it is a scan as anywhere: the count opens.
  await find.fill("");
  await find.tap();
  await scan(page, "LIN-TWP-BLU");
  await expect(page.locator("[id^=count-qty-]")).toBeFocused();
  await expect(page.locator("[id^=count-qty-]")).toHaveValue("");
});

test("Receive: a scan goes to the order line's box and changes no quantity", async ({ page }) => {
  await open(page, "/admin/stock/purchasing?tab=orders&orderFilter=due", "receiver");
  await page.getByRole("row").filter({ hasText: "Andaman Linen Supply" }).getByRole("button", { name: /^Receive PO-/ }).tap();
  const sheet = page.getByRole("dialog");
  const [bath, hand] = [sheet.getByLabel("Accepted now").first(), sheet.getByLabel("Accepted now").last()];
  await expect(bath).toHaveValue("24");
  await bath.tap();
  await scan(page, HAND_TOWEL);
  await expect(hand).toBeFocused();
  await expect(bath).toHaveValue("24");
  await expect(hand).toHaveValue("24");
  // With the cursor in a filled box, the next scan still changes nothing, and its Enter doesn't post.
  await scan(page, BATH_TOWEL);
  await expect(bath).toBeFocused();
  await expect(bath).toHaveValue("24");
  await expect(hand).toHaveValue("24");
  await scan(page, "8850000000048");
  await expect(sheet.getByTestId("receive-scan-note")).toContainText("Still water · 500 ml isn’t on this order.");
  await expect(sheet.getByRole("button", { name: "Receive 48 units" })).toBeVisible();
  await expect(sheet).toBeVisible();
  expect(await sidewaysScroll(page)).toBeLessThanOrEqual(0);
});

test("Receive without an order: a scan adds a blank line once, and goes to it", async ({ page }) => {
  await open(page, "/admin/stock/purchasing?tab=receipts", "receiver");
  await page.getByRole("button", { name: /^Receive/ }).first().tap();
  const sheet = page.getByRole("dialog");
  await sheet.getByText("Receive without PO").tap();
  // Tonic water is on no open order.
  await sheet.getByRole("textbox", { name: "Scan or type a barcode or SKU" }).tap();
  await scan(page, "8850000000055");
  const quantity = sheet.locator("[id^=direct-line-qty-]");
  await expect(quantity).toHaveCount(1);
  await expect(quantity).toBeFocused();
  await expect(quantity).toHaveValue("");
  await scan(page, "8850000000055");
  await expect(quantity).toHaveCount(1);
  await expect(quantity).toHaveValue("");
  // A scan leaves the box until its item is found, so nothing typed meanwhile lands on another one.
  await expect(quantity).toBeFocused();
  await page.keyboard.type("6");
  await scan(page, "8850000000055");
  await expect(quantity).toHaveValue("6");
});

test("Receive with nothing chosen: a scan picks the item's one open order, or goes on without an order", async ({ page }) => {
  await open(page, "/admin/stock/purchasing?tab=receipts", "receiver");
  const start = async () => {
    await page.getByRole("button", { name: /^Receive/ }).first().tap();
    await expect(page.getByRole("dialog").getByRole("textbox", { name: "Scan or type a barcode or SKU" })).toBeVisible();
  };
  const sheet = page.getByRole("dialog");
  await start();
  // Bath towel is on one open order: the sheet switches to it and goes to its line.
  await scan(page, BATH_TOWEL);
  await expect(sheet.getByLabel("Accepted now").first()).toBeFocused();
  await expect(sheet.locator("[id^=direct-line-qty-]")).toHaveCount(0);

  await page.reload();
  await page.locator("[data-signed-in=receiver]").waitFor({ timeout: 60_000 });
  await start();
  // Tonic water is on no open order: a blank line on a delivery without one.
  await scan(page, "8850000000055");
  await expect(sheet.locator("[id^=direct-line-qty-]")).toBeFocused();
  await expect(sheet.locator("[id^=direct-line-qty-]")).toHaveValue("");
});

test("product editor: a scanned barcode goes into its box, a duplicate is refused by name, and history shows it", async ({ page }) => {
  await open(page, "/admin/stock/products", "lead");
  await page.getByRole("button", { name: "New product" }).tap();
  const sheet = page.getByRole("dialog", { name: "New product" });
  await sheet.getByLabel("Product name").fill("Bamboo cup");
  await sheet.getByLabel("Price (THB)").fill("90");
  await sheet.locator("summary").filter({ hasText: "More" }).first().tap();
  const field = sheet.getByRole("textbox", { name: "Barcode" });
  await field.tap();
  await page.keyboard.type("12");
  await scan(page, BATH_TOWEL);
  await expect(field).toHaveValue(BATH_TOWEL);
  // A scan with the cursor in the price changes neither, and saves nothing.
  await sheet.getByLabel("Price (THB)").tap();
  await scan(page, HAND_TOWEL);
  await expect(sheet.getByLabel("Price (THB)")).toHaveValue("90");
  await expect(field).toHaveValue(BATH_TOWEL);
  await sheet.getByRole("button", { name: "Create product" }).tap();
  await expect(sheet.getByRole("alert")).toContainText("That barcode is already on Bath towel · White.");
  // The server's refusal, and nothing else, reached the console.
  expect(errors.splice(0)).toEqual([expect.stringContaining("status of 500")]);
  await field.fill("8850000000093");
  await expect(sheet).toContainText("The last digit doesn’t fit this barcode");
  await sheet.getByRole("button", { name: "Create product" }).tap();
  await expect(sheet).toHaveCount(0);
});

test("Receive: opening from an order leaves the cursor out of the scan box, and no scan posts, however it stalls", async ({ page }) => {
  test.setTimeout(90_000);
  await open(page, "/admin/stock/purchasing?tab=orders&orderFilter=due", "receiver");
  await page.getByRole("row").filter({ hasText: "Andaman Linen Supply" }).getByRole("button", { name: /^Receive PO-/ }).tap();
  const sheet = page.getByRole("dialog");
  const [bath, hand] = [sheet.getByLabel("Accepted now").first(), sheet.getByLabel("Accepted now").last()];
  await expect(bath).toHaveValue("24");
  // The sheet itself has the focus: a scan made straight away finds its item and is typed into no field.
  await expect(sheet).toBeFocused();
  const reference = sheet.getByLabel(/Delivery reference/);
  await scan(page, HAND_TOWEL);
  await expect(hand).toBeFocused();
  await expect(reference).toHaveValue("");
  const button = sheet.getByRole("button", { name: "Receive 48 units" });

  // One stall in the middle of the code, into a filled box: nothing of it stays.
  for (const [at, stall] of [[3, 80], [8, 200], [12, 120]] as const) {
    await bath.tap();
    await scan(page, HAND_TOWEL, { at, stall });
    await expect(hand).toBeFocused();
    await expect(bath).toHaveValue("24");
    await expect(hand).toHaveValue("24");
  }
  // Enter in a text field posts nothing, and a stall just before the end leaves too little to be a scan of its own.
  await reference.tap();
  await scan(page, HAND_TOWEL, { at: 11, stall: 200 });
  // A code may be scanned into a reference on purpose, so it stays there, and the sheet says so.
  await expect(reference).toHaveValue(HAND_TOWEL);
  await expect(sheet).toContainText("Scanned into Delivery reference");
  await reference.tap();
  await page.keyboard.press("Enter");
  // Nor does a scan with the post button focused, ended by Enter or by Tab.
  for (const end of ["Enter", "Tab"]) {
    await button.focus();
    await scan(page, "DN-7", { end });
  }
  await button.focus();
  await scan(page, HAND_TOWEL, { at: 10, stall: 350 });
  await page.waitForTimeout(800);
  await expect(sheet).toBeVisible();
  await expect(button).toBeVisible();
  await expect(page.getByTestId("toast").filter({ hasText: /received/i })).toHaveCount(0);

  // A barcode that was not read as a scan (a very slow scanner) is refused, not cut down to a number.
  await bath.tap();
  await page.keyboard.press("ControlOrMeta+a");
  await page.keyboard.type(HAND_TOWEL, { delay: 80 });
  await expect(bath).toHaveValue(HAND_TOWEL);
  await page.keyboard.press("Enter");
  await page.waitForTimeout(600);
  // Posting is refused and says why; the number is not cut down to a shorter one.
  await sheet.getByRole("button", { name: /^Receive \d+ units/ }).tap();
  await expect(sheet).toContainText("That looks like a barcode.");
  await expect(bath).toHaveValue(HAND_TOWEL);
  await expect(page.getByTestId("toast").filter({ hasText: /received/i })).toHaveCount(0);
});

test("camera: cancelling puts the cursor back in the box it came from", async ({ page }) => {
  await fakeCamera(page, "granted");
  await open(page, "/admin/stock/balances", "receiver");
  const find = page.getByRole("searchbox", { name: "Search catalog by name or SKU" });
  await find.tap();
  await page.getByRole("button", { name: "Scan a barcode" }).tap();
  const dialog = page.getByTestId("barcode-scan-dialog");
  await dialog.getByRole("button", { name: "Cancel" }).tap();
  await expect(dialog).toHaveCount(0);
  await expect(find).toBeFocused();
  expect(await find.evaluate((node: HTMLInputElement) => node.scrollWidth <= node.clientWidth), "the placeholder fits").toBe(true);
});

/** A camera that shows a blank picture, and a reader that "sees" `window.__barcode`. */
async function fakeCamera(page: Page, camera: "granted" | "denied" | "missing") {
  await page.addInitScript((camera) => {
    const win = window as unknown as { __barcode?: string; BarcodeDetector: unknown; __tracks: MediaStreamTrack[] };
    win.__tracks = [];
    win.BarcodeDetector = class {
      static getSupportedFormats = async () => ["ean_13", "ean_8", "code_128"];
      detect = async () => (win.__barcode ? [{ rawValue: win.__barcode, format: "ean_13" }] : []);
    };
    navigator.mediaDevices.enumerateDevices = async () => [{ kind: "videoinput" } as MediaDeviceInfo];
    navigator.mediaDevices.getUserMedia = async () => {
      if (camera === "denied") throw new DOMException("Permission denied", "NotAllowedError");
      if (camera === "missing") throw new DOMException("Requested device not found", "NotFoundError");
      const canvas = Object.assign(document.createElement("canvas"), { width: 640, height: 480 });
      canvas.getContext("2d")!.fillRect(0, 0, 640, 480);
      const stream = canvas.captureStream(5);
      win.__tracks.push(...stream.getTracks());
      return stream;
    };
  }, camera);
}
const scannerLoaded = (page: Page) =>
  page.evaluate(() => performance.getEntriesByType("resource").some((entry) => /BarcodeScanDialog/.test(entry.name)));

test("camera: its code loads on the first tap, what it reads is looked up, and it turns off", async ({ page }) => {
  await fakeCamera(page, "granted");
  await open(page, "/admin/stock/balances", "receiver");
  const button = page.getByRole("button", { name: "Scan a barcode" });
  await expect(button).toBeVisible();
  expect(await tapHeight(button)).toBeGreaterThanOrEqual(44);
  expect(await scannerLoaded(page), "camera code before the tap").toBe(false);
  await button.tap();
  const dialog = page.getByTestId("barcode-scan-dialog");
  await expect(dialog).toContainText("Looking for a barcode");
  await page.evaluate((code) => { (window as unknown as { __barcode: string }).__barcode = code; }, BATH_TOWEL);
  await expect(dialog).toHaveCount(0);
  await expect(page.locator("[id^=count-qty-]")).toBeFocused();
  expect(await page.evaluate(() => (window as unknown as { __tracks: MediaStreamTrack[] }).__tracks.map((track) => track.readyState))).toEqual(["ended"]);
  expect(await sidewaysScroll(page)).toBeLessThanOrEqual(0);
});

for (const [camera, line] of [["denied", "Camera access was refused."], ["missing", "No camera was found."]] as const) {
  test(`camera ${camera}: one line says so`, async ({ page }) => {
    await fakeCamera(page, camera);
    await open(page, "/admin/stock/balances", "lead");
    await page.getByRole("button", { name: "Scan a barcode" }).tap();
    await expect(page.getByTestId("barcode-scan-problem")).toContainText(line);
  });
}

test("no camera button where the browser can't read a barcode", async ({ page }) => {
  await page.addInitScript(() => { delete (window as { BarcodeDetector?: unknown }).BarcodeDetector; });
  await open(page, "/admin/stock/balances", "lead");
  await expect(page.getByRole("row").filter({ hasText: "LIN-TWB-WHI" })).toBeVisible();
  await expect(page.getByRole("button", { name: "Scan a barcode" })).toHaveCount(0);
});

test("Enter is kept off stock forms, but saves in the supplier editor", async ({ page }) => {
  await open(page, "/admin/stock/purchasing?tab=suppliers", "buyer");
  await page.getByRole("button", { name: "Add supplier" }).first().tap();
  const sheet = page.getByRole("dialog");
  const name = sheet.getByRole("textbox", { name: "Supplier name" });
  await name.tap();
  await page.keyboard.type("Choeng Mon Bamboo", { delay: 90 });
  await page.keyboard.press("Enter");
  await expect(sheet).toBeHidden();
  await expect(page.locator("main")).toContainText("Choeng Mon Bamboo");
});

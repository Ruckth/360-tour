import { expect, test, type Locator, type Page } from "@playwright/test";

/*
 * Checkout layout and receipt printing in a real browser, on the fixture backend.
 * "Enlarged text" sets the root font to 32px (200% of the 16px default) at an unchanged CSS
 * viewport, which scales rem-based text and spacing the way a large browser text size does.
 */

const ENLARGED = "32px";
const TENDERS = ["Cash", "PromptPay", "Card", "Transfer", "Split payment"];
const PX_PER_MM = 96 / 25.4;
const PT_PER_MM = 72 / 25.4;
const EVIDENCE = process.env.CHECKOUT_LAYOUT_EVIDENCE;

/** Page count and first page size (pt) of a Chromium PDF, whose page dictionaries are plain text. */
function pdfPages(pdf: Buffer) {
  const text = pdf.toString("latin1");
  const box = /\/MediaBox\s*\[\s*0 0 ([\d.]+) ([\d.]+)\s*\]/.exec(text);
  return { count: text.match(/\/Type\s*\/Page\b/g)?.length ?? 0, first: { width: Number(box?.[1]), height: Number(box?.[2]) } };
}

test("320px enlarged checkout keeps the page and catalog actions inside the viewport", async ({ page }) => {
  await open(page, { width: 320, height: 740 });
  await setRootFont(page, ENLARGED);
  expect.soft(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(320);
  await expectReachable(page, page.getByRole("button", { name: "Orders", exact: true }), "Orders");
  // At phone width New order (with Add booking) sits in the header's ⋯.
  await expectReachable(page, page.getByRole("button", { name: "More checkout actions", exact: true }), "More checkout actions");
  const firstTab = page.getByRole("tab", { name: "Frequent", exact: true });
  await firstTab.focus();
  await firstTab.press("End");
  await expect(page.getByRole("tab", { name: "Extras", exact: true })).toHaveAttribute("aria-selected", "true");
  await expectReachable(page, page.getByRole("tab", { name: "Extras", exact: true }), "last catalog tab");
  await page.getByRole("tab", { name: "Extras", exact: true }).press("Home");
  const tile = page.getByRole("button", { name: /^Thai massage 60.*Add to order/ });
  await tile.scrollIntoViewIfNeeded();
  const geometry = await tile.evaluate((el) => {
    const icon = Array.from(el.querySelectorAll("span")).find(node => node.classList.contains("sr-only") && node.textContent === "Add to order")!.parentElement!;
    return { overflow: el.scrollWidth - el.clientWidth, right: icon.getBoundingClientRect().right, left: icon.getBoundingClientRect().left };
  });
  expect.soft(geometry.overflow).toBeLessThanOrEqual(1);
  expect.soft(geometry.left).toBeGreaterThanOrEqual(0);
  expect.soft(geometry.right).toBeLessThanOrEqual(320);
  await expectReachable(page, tile.locator("span.sr-only").filter({ hasText: "Add to order" }).locator(".."), "catalog add control");
  await shot(page, "catalog-text200-320");
});

test("phone catalog cards stay about 78px and a long total never truncates View order", async ({ page }) => {
  for (const width of [360, 390, 430]) {
    await open(page, { width, height: 844 }, "?lines=13");
    const tiles = page.locator("#checkout-catalog button").filter({ has: page.locator("span.sr-only", { hasText: "Add to order" }) });
    const heights = await tiles.evaluateAll((els) => els.slice(0, 5).map((el) => el.getBoundingClientRect().height));
    for (const height of heights) expect.soft(height, `${width}px tile`).toBeLessThanOrEqual(80);
    const bar = page.locator("[data-admin-bottom-bar]");
    await expect(bar.getByTestId("bar-cash")).toContainText("฿1,010,077.90");
    const label = bar.getByText("View order", { exact: true });
    expect.soft(await label.evaluate((el) => el.scrollWidth - el.clientWidth), `${width}px label`).toBeLessThanOrEqual(0);
    expect.soft(await bar.evaluate((el) => el.scrollWidth - el.clientWidth), `${width}px bar`).toBeLessThanOrEqual(0);
  }
});

test("360px cash receipt shows the change without opening the preview", async ({ page }) => {
  await open(page, { width: 360, height: 780 });
  await page.getByRole("button", { name: /^Thai massage 60.*Add to order/ }).click();
  await page.getByTestId("bar-cash").click();
  const sheet = page.getByRole("dialog");
  await sheet.getByLabel("Cash received").fill("1500");
  await sheet.getByRole("button", { name: "Confirm · ฿1,200 cash received" }).click();
  const change = page.getByTestId("receipt-change");
  await expect(change).toHaveText("Cash received ฿1,500 · Change due ฿300");
  await expect(change).toBeInViewport();
});

async function open(page: Page, viewport: { width: number; height: number }, query = "") {
  await page.setViewportSize(viewport);
  await page.goto(`/tests/browser/checkout.html${query}`);
  await page.locator("[data-fixture-ready]").waitFor();
}

async function setRootFont(page: Page, size: string) {
  await page.evaluate((value) => { document.documentElement.style.fontSize = value; }, size);
  // Let transitions and layout settle.
  await page.waitForTimeout(400);
}

async function openOrderSheet(page: Page) {
  await page.getByRole("button", { name: /open the order/ }).click();
  const sheet = page.getByRole("dialog");
  await expect(sheet).toBeVisible();
  await page.waitForTimeout(300);
  return sheet;
}

async function shot(page: Page, name: string) {
  if (EVIDENCE) await page.screenshot({ path: `${EVIDENCE}/${name}.png` });
}

type Reach = { left: number; right: number; top: number; bottom: number; hit: boolean; overflowX: number };

/**
 * Scrolls the element into view the way keyboard focus or a swipe would, then reports whether it
 * lies wholly inside the viewport, is the top element at its centre (not covered), and whether
 * its own content overflows it horizontally.
 */
function reach(locator: Locator): Promise<Reach> {
  return locator.evaluate((element) => {
    element.scrollIntoView({ block: "nearest", inline: "nearest" });
    const rect = element.getBoundingClientRect();
    // Disabled buttons ignore the pointer; hit-test them as if enabled.
    const style = (element as HTMLElement).style;
    const pointerEvents = style.pointerEvents;
    style.pointerEvents = "auto";
    const top = document.elementFromPoint(rect.left + rect.width / 2, rect.top + Math.min(rect.height / 2, 20));
    style.pointerEvents = pointerEvents;
    return {
      left: rect.left,
      right: rect.right,
      top: rect.top,
      bottom: rect.bottom,
      hit: !!top && (top === element || element.contains(top)),
      overflowX: element.scrollWidth - element.clientWidth,
    };
  });
}

async function expectReachable(page: Page, locator: Locator, label: string) {
  const viewport = page.viewportSize()!;
  const box = await reach(locator);
  expect.soft(box.left, `${label} left edge`).toBeGreaterThanOrEqual(0);
  expect.soft(box.right, `${label} right edge`).toBeLessThanOrEqual(viewport.width + 0.5);
  expect.soft(box.top, `${label} top edge`).toBeGreaterThanOrEqual(0);
  expect.soft(box.bottom, `${label} bottom edge`).toBeLessThanOrEqual(viewport.height + 0.5);
  expect.soft(box.hit, `${label} is not covered`).toBe(true);
  expect.soft(box.overflowX, `${label} label fits`).toBeLessThanOrEqual(1);
}

/** The nearest scrolling ancestor of the first order row: the rows' own viewport. */
function rowsViewport(sheet: Locator) {
  return sheet.locator("li button[aria-expanded]").first().evaluate((row) => {
    let node = row.parentElement;
    while (node && !["auto", "scroll"].includes(getComputedStyle(node).overflowY)) node = node.parentElement;
    return node ? { clientHeight: node.clientHeight, scrollHeight: node.scrollHeight } : null;
  });
}

/** A money amount reads as one number: it fits on a single line instead of breaking between digits. */
async function expectOneLine(locator: Locator, label: string) {
  const lines = await locator.evaluate((el) => el.getBoundingClientRect().height / parseFloat(getComputedStyle(el).fontSize));
  expect.soft(lines, `${label} on one line`).toBeLessThan(1.9);
}

type Box = { x: number; y: number; width: number; height: number };

/** Boxes of several controls in one layout, without scrolling between reads. */
async function boxesOf(locators: Locator[]) {
  const boxes: Box[] = [];
  for (const locator of locators) boxes.push((await locator.boundingBox())!);
  return boxes;
}

function overlaps(a: Box, b: Box) {
  return a.x < b.x + b.width - 0.5 && b.x < a.x + a.width - 0.5 && a.y < b.y + b.height - 0.5 && b.y < a.y + a.height - 0.5;
}

test.describe("order panel under enlarged text (RA-01)", () => {
  for (const { lines, name } of [{ lines: 2, name: "ordinary" }, { lines: 13, name: "long" }]) {
    test(`phone 390x844, ${name} order: actions, tenders and rows stay usable`, async ({ page }) => {
      await open(page, { width: 390, height: 844 }, `?lines=${lines}`);
      const sheet = await openOrderSheet(page);
      await setRootFont(page, ENLARGED);
      await shot(page, `order-sheet-text200-${name}-top`);

      const width = await sheet.evaluate((el) => ({ scroll: el.scrollWidth, client: el.clientWidth }));
      expect.soft(width.scroll, "sheet has no horizontal overflow").toBeLessThanOrEqual(width.client + 1);

      for (const label of ["Close order", "More order actions"]) {
        await expectReachable(page, sheet.getByRole("button", { name: label === "Cash" ? /^Cash(?: ฿[\d,.]+)?$/ : label, exact: true }), label);
      }

      const rows = await rowsViewport(sheet);
      expect(rows, "rows have a scrolling viewport").not.toBeNull();
      expect.soft(rows!.clientHeight, "rows viewport keeps a usable height").toBeGreaterThanOrEqual(200);

      // The last row can be brought into view and tapped.
      await expectReachable(page, sheet.locator("li button[aria-expanded]").last(), "last order row");

      const tenders = TENDERS.map((label) => sheet.getByRole("button", { name: label === "Cash" ? /^Cash(?: ฿[\d,.]+)?$/ : label, exact: true }));
      for (const [index, button] of tenders.entries()) await expectReachable(page, button, TENDERS[index]);
      const boxes = await boxesOf(tenders);
      for (let i = 0; i < boxes.length; i += 1) {
        for (let j = i + 1; j < boxes.length; j += 1) expect.soft(overlaps(boxes[i], boxes[j]), `${TENDERS[i]} and ${TENDERS[j]} do not overlap`).toBe(false);
      }
      const due = await reach(sheet.getByTestId("order-due"));
      expect.soft(due.right, "due amount stays inside the sheet").toBeLessThanOrEqual(390.5);
      await expectOneLine(sheet.getByTestId("order-due"), "due amount");
      await shot(page, `order-sheet-text200-${name}-footer`);
    });
  }

  test("phone 390x844: cash and split payment controls fit", async ({ page }) => {
    await open(page, { width: 390, height: 844 }, "?lines=13");
    const sheet = await openOrderSheet(page);
    await setRootFont(page, ENLARGED);

    await sheet.getByRole("button", { name: "Split payment", exact: true }).click();
    // The tender row stays on top of the panel; the payment date opens below it.
    const tenders = sheet.getByRole("group", { name: "Take payment by" });
    for (const label of TENDERS) await expectReachable(page, tenders.getByRole("button", { name: label, exact: true }), label);
    await sheet.getByRole("button", { name: "Change date" }).click();
    await expectReachable(page, sheet.getByLabel("Money received date · Bangkok time"), "payment business date");
    const paymentWidth = await sheet.evaluate((el) => ({ scroll: el.scrollWidth, client: el.clientWidth }));
    expect.soft(paymentWidth.scroll, "payment sheet has no horizontal overflow").toBeLessThanOrEqual(paymentWidth.client + 1);
    // The summary appears, and a part can be collected, once every payment has an amount.
    await sheet.getByLabel("Payment 1 amount").fill("500");
    await expect(sheet.getByTestId("split-remaining")).toContainText(/Covered · ฿[\d,.]+ in 2 payments/);
    const controls = [
      sheet.getByRole("radiogroup", { name: "Payment 1 method" }).getByRole("radio", { name: "Cash", exact: true }),
      sheet.getByRole("radiogroup", { name: "Payment 1 method" }).getByRole("radio", { name: "Transfer", exact: true }),
      sheet.getByLabel("Payment 1 amount"),
      sheet.getByRole("button", { name: "Collect ฿500", exact: true }),
      sheet.getByRole("radiogroup", { name: "Payment 2 method" }).getByRole("radio", { name: "Card", exact: true }),
      sheet.getByLabel("Payment 2 amount"),
      sheet.getByRole("button", { name: /^Charge ฿[\d,.]+$/ }),
      sheet.getByRole("button", { name: "Add payment" }),
    ];
    for (const [index, control] of controls.entries()) await expectReachable(page, control, `split control ${index + 1}`);
    await controls[2].scrollIntoViewIfNeeded();
    const boxes = await boxesOf(controls.slice(0, 4));
    for (let i = 0; i < 4; i += 1) {
      for (let j = i + 1; j < 4; j += 1) expect.soft(overlaps(boxes[i], boxes[j]), `split row controls ${i + 1} and ${j + 1}`).toBe(false);
    }
    const amount = await sheet.getByLabel("Payment 1 amount").boundingBox();
    expect.soft(amount!.width, "amount field keeps room to type").toBeGreaterThanOrEqual(96);
    await shot(page, "pay-split-text200");

    await tenders.getByRole("button", { name: "Cash", exact: true }).click();
    const notes = sheet.getByRole("group", { name: "Notes handed over" }).getByRole("button");
    await expect(notes).toHaveCount(3);
    for (const index of [0, 1, 2]) await expectReachable(page, notes.nth(index), `note chip ${index + 1}`);
    await expectReachable(page, sheet.getByLabel("Cash received"), "Cash received");
    const confirm = sheet.getByRole("button", { name: /^Confirm · ฿[\d,.]+ cash received$/ });
    await expectReachable(page, confirm, "Confirm cash");
    await expectReachable(page, sheet.getByRole("button", { name: "Not taken", exact: true }), "Not taken");
    const label = await confirm.evaluate((el) => ({ scroll: el.scrollWidth, client: el.clientWidth }));
    expect.soft(label.scroll, "the money button's label wraps inside it").toBeLessThanOrEqual(label.client + 1);
    await shot(page, "pay-cash-text200");
  });
});

test("phone cash entry and confirmation stay visible above a reduced keyboard viewport", async ({ page }) => {
  await open(page, { width: 360, height: 800 }, "?lines=13");
  const sheet = await openOrderSheet(page);
  await sheet.getByRole("button", { name: /^Cash(?: ฿[\d,.]+)?$/, exact: true }).click();
  // ฿1,010,077.90 beside "Order" and Close: whole, and not under them.
  expect(await sheet.getByTestId("pay-header-due").evaluate((due) => due.scrollWidth - due.clientWidth), "the amount to collect fits its place").toBeLessThanOrEqual(0);
  const input = sheet.getByLabel("Cash received");
  await input.focus();
  await page.setViewportSize({ width: 360, height: 464 });
  await input.fill("1200");
  // Whatever the total, the money button (Confirm, or Short while too little) stays in view.
  const confirm = sheet.getByTestId("pay-confirm");
  await expect.poll(async () => {
    const [field, action] = await boxesOf([input, confirm]);
    return field.y >= 0 && field.y + field.height <= action.y && action.y + action.height <= 464.5;
  }).toBe(true);
});

/** Cash spans the pane; secondary tenders form equal columns at the pane’s container width. */
async function expectFullTenderRow(scope: Locator) {
  const cash = (await scope.getByRole("button", { name: /^Cash ฿[\d,.]+$/, exact: true }).boundingBox())!;
  const buttons = TENDERS.slice(1).map((label) => scope.getByRole("button", { name: label, exact: true }));
  const secondary = await boxesOf(buttons);
  for (const button of buttons) {
    expect(await button.evaluate(el => el.scrollWidth <= el.clientWidth), "payment label fits its button").toBe(true);
  }
  const columns = cash.width >= 352 ? 4 : 2;
  expect(cash.height, "primary cash target").toBeGreaterThanOrEqual(56);
  for (const [index, box] of secondary.entries()) {
    expect(box.y, "secondary actions below Cash").toBeGreaterThanOrEqual(cash.y + cash.height);
    expect(box.width, "equal secondary columns").toBeCloseTo((cash.width - (columns - 1) * 6) / columns, 0);
    expect(box.y, "secondary row alignment").toBeCloseTo(secondary[Math.floor(index / columns) * columns].y, 0);
  }
}

test.describe("order panel at normal text keeps its compact layout", () => {
  for (const viewport of [{ width: 390, height: 844 }, { width: 320, height: 568 }, { width: 360, height: 800 }, { width: 844, height: 390 }]) {
    test(`phone ${viewport.width}x${viewport.height}`, async ({ page }) => {
      await open(page, viewport, "?lines=13");
      const sheet = await openOrderSheet(page);
      const tops: number[] = [];
      for (const label of [...TENDERS, "Close order", "More order actions"]) {
        // Visible as laid out, without any scrolling.
        const box = (await sheet.getByRole("button", { name: label === "Cash" ? /^Cash(?: ฿[\d,.]+)?$/ : label, exact: true }).boundingBox())!;
        expect(box.y, `${label} top`).toBeGreaterThanOrEqual(0);
        expect(box.y + box.height, `${label} bottom`).toBeLessThanOrEqual(viewport.height + 0.5);
        expect(box.x + box.width, `${label} right`).toBeLessThanOrEqual(viewport.width + 0.5);
        tops.push(box.y + box.height / 2);
      }
      // Cash spans the pane; secondary tenders use four columns or a deliberate 2×2 grid.
      expect(tops[5]).toBeCloseTo(tops[6], 0);
      await expectFullTenderRow(sheet);
      // Only the rows scroll; the panel itself does not.
      const panelScrolls = await sheet.getByTestId("order-panel-title").evaluate((title) => {
        let node = title.parentElement;
        while (node && !["auto", "scroll"].includes(getComputedStyle(node).overflowY)) node = node.parentElement;
        return node ? node.scrollHeight > node.clientHeight + 1 : false;
      });
      expect(panelScrolls, "panel itself does not scroll").toBe(false);
      const rows = await rowsViewport(sheet);
      expect(rows!.scrollHeight, "long order scrolls inside its rows").toBeGreaterThan(rows!.clientHeight);
      await shot(page, `order-sheet-normal-${viewport.width}x${viewport.height}`);
    });
  }

  test("desktop 1440x900 shows one order panel", async ({ page }) => {
    await open(page, { width: 1440, height: 900 }, "?lines=13");
    await expect(page.getByRole("complementary", { name: "Order" })).toBeVisible();
    await expect(page.getByRole("button", { name: /open the order/ })).toBeHidden();
    await expect(page.getByRole("button", { name: /^Cash(?: ฿[\d,.]+)?$/, exact: true })).toHaveCount(1);
    await expectFullTenderRow(page.getByRole("complementary", { name: "Order" }));
    await shot(page, "order-panel-desktop-1440");
  });
});

test.describe("custom item dialog under enlarged text (RA-02)", () => {
  for (const viewport of [{ width: 320, height: 740 }, { width: 390, height: 844 }]) {
    test(`${viewport.width}x${viewport.height}: dialog fits and scrolls`, async ({ page }) => {
      await open(page, viewport);
      await page.getByRole("tab", { name: "Extras" }).click();
      await page.getByRole("button", { name: "Custom item" }).click();
      const dialog = page.getByRole("dialog", { name: "Custom item" });
      await expect(dialog).toBeVisible();
      await setRootFont(page, ENLARGED);
      await shot(page, `custom-item-text200-${viewport.width}-top`);

      const box = (await dialog.boundingBox())!;
      expect.soft(box.y, "dialog top").toBeGreaterThanOrEqual(0);
      expect.soft(box.y + box.height, "dialog bottom").toBeLessThanOrEqual(viewport.height + 0.5);
      expect.soft(box.x, "dialog left").toBeGreaterThanOrEqual(0);
      expect.soft(box.x + box.width, "dialog right").toBeLessThanOrEqual(viewport.width + 0.5);
      const own = await dialog.evaluate((el) => ({ scroll: el.scrollWidth, client: el.clientWidth }));
      expect.soft(own.scroll, "no horizontal dialog overflow").toBeLessThanOrEqual(own.client + 1);

      for (const label of ["Close", "Cancel", "Add to order"]) {
        await expectReachable(page, dialog.getByRole("button", { name: label, exact: true }), label);
      }
      await expectReachable(page, dialog.getByLabel("Name"), "Name field");
      await expectReachable(page, dialog.getByRole("heading", { name: "Custom item" }), "heading");
      await dialog.evaluate((el) => el.scrollTo(0, 0));
      const [close, heading] = await boxesOf([dialog.getByRole("button", { name: "Close", exact: true }), dialog.getByRole("heading", { name: "Custom item" })]);
      expect.soft(overlaps(close, heading), "Close does not cover the heading").toBe(false);
      await dialog.getByRole("button", { name: "Add to order" }).scrollIntoViewIfNeeded();
      await shot(page, `custom-item-text200-${viewport.width}-scrolled`);

      // Still works: Cancel closes it.
      await dialog.getByRole("button", { name: "Cancel", exact: true }).click();
      await expect(dialog).toBeHidden();
    });
  }

  test("320x740 normal text: dialog needs no scrolling", async ({ page }) => {
    await open(page, { width: 320, height: 740 });
    await page.getByRole("tab", { name: "Extras" }).click();
    await page.getByRole("button", { name: "Custom item" }).click();
    const dialog = page.getByRole("dialog", { name: "Custom item" });
    await expect(dialog).toBeVisible();
    await page.waitForTimeout(300);
    const own = await dialog.evaluate((el) => ({ scrollH: el.scrollHeight, clientH: el.clientHeight }));
    expect(own.scrollH).toBeLessThanOrEqual(own.clientH + 1);
    await shot(page, "custom-item-normal-320");
  });
});

test.describe("receipt print page size (PM-01)", () => {
  for (const paper of [58, 80] as const) {
    test(`${paper} mm: the browser accepts the page size and prints one page that wide`, async ({ page }) => {
      await open(page, { width: 1280, height: 800 }, "?lines=3");
      await page.getByRole("button", { name: /^Cash(?: ฿[\d,.]+)?$/, exact: true }).click();
      await page.getByRole("button", { name: /^Confirm · ฿[\d,.]+ cash received$/ }).click();
      const receipt = page.getByRole("article", { name: "Receipt" });
      await expect(receipt).toBeVisible();
      // The business name arrives after the first paint; the page length is measured again then.
      await expect(receipt).toContainText("Auralis Cove Retreat");
      // Paper width is a per-device setting in ⋯; 80 mm until changed.
      if (paper === 58) {
        await page.getByRole("button", { name: "More receipt actions" }).click();
        await page.getByRole("menuitem", { name: "Use 58 mm paper" }).click();
      }

      // CSSOM: a parsed @page rule keeps a page size of the selected width.
      const size = await page.evaluate(() => {
        const sizes: string[] = [];
        const walk = (rules: CSSRuleList) => {
          for (const rule of Array.from(rules)) {
            if (rule instanceof CSSPageRule) sizes.push(rule.style.getPropertyValue("size"));
            else if ("cssRules" in rule) walk((rule as CSSGroupingRule).cssRules);
          }
        };
        for (const sheet of Array.from(document.styleSheets)) walk(sheet.cssRules);
        return sizes.filter(Boolean);
      });
      expect(size).toHaveLength(1);
      const [width, height] = size[0].split(" ");
      expect(width).toBe(`${paper}mm`);
      expect(height).toMatch(/^\d+(\.\d+)?mm$/);

      // Print rendering: Chromium's print pipeline produces a single page of that size.
      await page.emulateMedia({ media: "print" });
      const printed = await receipt.boundingBox();
      if (EVIDENCE) await page.screenshot({ path: `${EVIDENCE}/receipt-print-media-${paper}mm.png`, fullPage: true });
      expect(printed!.width).toBeCloseTo(paper * PX_PER_MM, 0);
      expect(printed!.height / PX_PER_MM, "page is at least as long as the receipt").toBeLessThanOrEqual(parseFloat(height));
      await page.emulateMedia({ media: null });

      const pdf = pdfPages(await page.pdf({ preferCSSPageSize: true, printBackground: true }));
      expect(pdf.count, "one page, no blank trailing pages").toBe(1);
      const pageSize = pdf.first;
      // Within 1pt: Chromium rounds the page to whole device pixels.
      expect(Math.abs(pageSize.width - paper * PT_PER_MM)).toBeLessThanOrEqual(1);
      expect(Math.abs(pageSize.height - parseFloat(height) * PT_PER_MM)).toBeLessThanOrEqual(1);
      if (EVIDENCE) {
        const { writeFile } = await import("node:fs/promises");
        await writeFile(`${EVIDENCE}/receipt-print-${paper}mm.pdf`, await page.pdf({ preferCSSPageSize: true, printBackground: true }));
      }
    });
  }
});

test.describe("receipt and orders hierarchy (K1, K8)", () => {
  test("390px enlarged receipt keeps every toolbar action reachable without horizontal overflow", async ({ page }) => {
    await open(page, { width: 390, height: 844 }, "?scenario=history");
    await setRootFont(page, ENLARGED);
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
    for (const name of ["Print", "New sale", "More receipt actions"]) {
      await expectReachable(page, page.getByRole("button", { name, exact: true }), name);
    }
    await page.getByRole("button", { name: "More receipt actions" }).click();
    await expectReachable(page, page.getByRole("menuitem", { name: "Share", exact: true }), "Share");
  });

  for (const viewport of [{ width: 390, height: 844 }, { width: 1280, height: 800 }]) {
    test(`${viewport.width}x${viewport.height}: New sale and ⋯ (Correct payment, Void…) are on screen without scrolling`, async ({ page }) => {
      await open(page, viewport, "?scenario=history");
      const receipt = page.getByRole("article", { name: "Receipt" });
      const preview = page.locator("details.receipt-preview");
      if (viewport.width === 390) {
        await expect(preview).not.toHaveAttribute("open");
        await expect(receipt).toHaveCount(0);
        await preview.locator("summary").click();
      }
      await expect(receipt).toBeVisible();
      const [newSale, moreButton, paper] = await boxesOf([page.getByRole("button", { name: "New sale", exact: true }), page.getByRole("button", { name: "More receipt actions", exact: true }), receipt]);
      // On a phone New sale is under the thumb, and the receipt scrolls clear of it.
      if (viewport.width === 390) {
        expect.soft(newSale.y, "New sale is in the bottom quarter").toBeGreaterThan(viewport.height * 0.75);
        expect.soft(newSale.y + newSale.height, "New sale is on screen").toBeLessThanOrEqual(viewport.height);
        expect.soft(newSale.width, "New sale is wide").toBeGreaterThan(300);
        await page.evaluate(() => window.scrollTo(0, document.documentElement.scrollHeight));
        const [barTop, end] = await boxesOf([page.getByTestId("receipt-new-sale"), receipt]);
        expect.soft(end.y + end.height, "the end of the receipt is above the bar").toBeLessThanOrEqual(barTop.y + 0.5);
        await page.evaluate(() => window.scrollTo(0, 0));
      }
      for (const [label, box] of [...(viewport.width === 390 ? [] : [["New sale", newSale] as const]), ["⋯", moreButton] as const]) {
        expect.soft(box.y, `${label} top`).toBeGreaterThanOrEqual(0);
        expect.soft(box.y + box.height, `${label} bottom, unscrolled`).toBeLessThanOrEqual(viewport.height);
        expect.soft(box.x + box.width, `${label} right`).toBeLessThanOrEqual(viewport.width + 0.5);
        expect.soft(box.y + box.height, `${label} above the receipt`).toBeLessThanOrEqual(paper.y);
      }
      expect.soft(await page.evaluate(() => document.documentElement.scrollWidth), "no horizontal page overflow").toBeLessThanOrEqual(viewport.width);
      // One closed History holds the record and its ledgers; the header says when it was corrected.
      await expect(page.getByText(/· corrected$/)).toBeVisible();
      await expect(page.getByTestId("receipt-history")).not.toHaveAttribute("open");
      await expect(page.getByRole("region", { name: "Payment corrections" })).toHaveCount(0);
      await shot(page, `receipt-toolbar-${viewport.width}`);
    });
  }

  test("390x844, normal and enlarged text: Restore… sits beside its row with a 44px target", async ({ page }) => {
    await open(page, { width: 390, height: 844 }, "?scenario=source-conflict");
    await page.getByRole("button", { name: "Orders", exact: true }).click();
    const dialog = page.getByRole("dialog");
    await dialog.getByRole("radio", { name: "Discarded", exact: true }).click();
    const item = dialog.locator("li").filter({ has: page.getByRole("button", { name: /^Restore Order/ }) }).first();
    const restore = item.getByRole("button", { name: /^Restore Order/ });
    const open_ = item.locator("[data-slot=row-action]");
    for (const size of ["16px", ENLARGED]) {
      await setRootFont(page, size);
      const [rowBox, restoreBox, dialogBox] = await boxesOf([open_, restore, dialog]);
      expect.soft(restoreBox.height, `Restore height at ${size}`).toBeGreaterThanOrEqual(44);
      expect.soft(restoreBox.x, `Restore is beside the row at ${size}`).toBeGreaterThanOrEqual(rowBox.x + rowBox.width - 0.5);
      expect.soft(restoreBox.y + restoreBox.height / 2, `Restore centred on its row at ${size}`).toBeGreaterThan(rowBox.y);
      expect.soft(restoreBox.y + restoreBox.height / 2).toBeLessThan(rowBox.y + rowBox.height);
      expect.soft(restoreBox.x + restoreBox.width, `Restore inside the dialog at ${size}`).toBeLessThanOrEqual(dialogBox.x + dialogBox.width + 0.5);
      const overflow = await restore.evaluate((el) => el.scrollWidth - el.clientWidth);
      expect.soft(overflow, `Restore label fits at ${size}`).toBeLessThanOrEqual(1);
      await shot(page, `orders-row-actions-${size}`);
    }
  });
});

/** Item tiles of the catalogue that are whole inside the first screen, above the bottom bar. */
async function tilesOnFirstScreen(page: Page) {
  const tiles = page.locator("#checkout-catalog button").filter({ has: page.locator("span.sr-only", { hasText: /Add to order|Choose a duration/ }) });
  await tiles.first().waitFor();
  return tiles.evaluateAll((els) => {
    const floor = document.querySelector("[data-admin-bottom-bar]")!.getBoundingClientRect().top;
    const boxes = els.map((el) => el.getBoundingClientRect());
    // How many would fit, from the first row down to the bar: the fixture has only a few items.
    const columns = new Set(boxes.map((box) => Math.round(box.left))).size;
    const rows = Math.floor((floor - boxes[0].top + 8) / (boxes[0].height + 8));
    return { fit: rows * columns, lefts: [...new Set(boxes.slice(0, 2).map((box) => Math.round(box.left)))].length };
  });
}

test("phones show two item tiles to a row", async ({ page }) => {
  for (const [width, height] of [[360, 740], [390, 844]]) {
    await open(page, { width, height });
    const seen = await tilesOnFirstScreen(page);
    console.log(`${width}x${height}: room for ${seen.fit} tiles on the first screen`);
    expect.soft(seen.lefts, `${width}px columns`).toBe(2);
    expect.soft(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width);
    await shot(page, `catalog-two-columns-${width}`);
  }
});

test("tablets held upright show the order beside the catalogue", async ({ page }) => {
  for (const [width, height] of [[768, 1024], [820, 1180], [1024, 768]]) {
    for (const size of ["", ENLARGED]) {
      await open(page, { width, height }, "?lines=3");
      if (size) await setRootFont(page, size);
      const order = page.getByRole("complementary", { name: "Order" });
      await expect(order, `${width}px`).toBeVisible();
      await expect(page.locator("[data-admin-bottom-bar]")).toBeHidden();
      const wide = await page.evaluate(() => [document.scrollingElement!, document.querySelector('[aria-label="Order"]')!, document.querySelector("#checkout-catalog")!]
        .map((el) => el.scrollWidth - el.clientWidth));
      expect.soft(Math.max(...wide), `${width}px ${size} sideways: ${wide}`).toBeLessThanOrEqual(1);
      await expectReachable(page, order.getByRole("button", { name: /^Cash/ }), `${width}px ${size} Cash`);
      await shot(page, `side-by-side-${width}${size ? "-large" : ""}`);
    }
  }
});

import { expect, test, type Locator, type Page, type TestInfo } from "@playwright/test";
import { DESK_NOW } from "../helpers/desk-taps";
import { audit } from "./audit";
import { LayoutRun, VIEWPORTS, boxOverlap, surfaceCovers } from "./check-layout";
import { LONG, LONG_VALUES } from "./long-data";

/*
 * The layout suite (plan L1): real screens on their component fixtures in ?layout mode (long data,
 * production fonts), on phones and a tablet with touch and a desktop with a mouse. Each case runs
 * the geometry check inside each state (queue full, sheet open, editor open) plus the exact checks
 * for its known findings. Known bugs are listed in expected-failures.ts; anything else fails.
 */
test.use({ timezoneId: "Asia/Bangkok" });

/** Text-width checks allow this much (px), so font rasterising differences between macOS and the
 * Linux CI runners can't flip them. */
const TEXT_SLACK = 3;

type Vp = (typeof VIEWPORTS)[number];
async function open(page: Page, info: TestInfo, vp: Vp, name: string, url: string) {
  await page.goto(url);
  const run = new LayoutRun(page, name, vp, info);
  await run.assertEnvironment();
  return run;
}

/** Hover (fine pointers only) and keyboard focus must light the whole row: its controls and opened editor. */
async function expectRowSurface(run: LayoutRun, state: string, locator: string, row: Locator, trigger: Locator) {
  for (const mode of run.coarse ? (["focus"] as const) : (["hover", "focus"] as const)) {
    const covers = await surfaceCovers(row, trigger, mode);
    run.expectExact(state, `row-surface-${mode}`, locator, covers.lit > 0 && covers.outside.length === 0, covers);
  }
}

/** Per option of a segmented control: how far its label overflows its box, and how many lines it takes. */
const optionLabels = (options: Locator) => options.evaluateAll((els) => els.map((el) => {
  const range = document.createRange();
  range.selectNodeContents(el);
  const cs = getComputedStyle(el);
  const room = el.clientWidth - parseFloat(cs.paddingLeft) - parseFloat(cs.paddingRight);
  const lines = new Set(Array.from(range.getClientRects()).filter((r) => r.width > 0).map((r) => Math.round(r.top))).size;
  return { over: Math.round((range.getBoundingClientRect().width - room) * 10) / 10, lines };
}));

test("audit: flags sideways panes, exempts intentional scrollers and never reports text", async ({ page }) => {
  await page.setContent(`<main style="width:300px">
    <div style="overflow-y:auto;height:60px"><p style="width:400px">${LONG.name}</p></div>
    <div role="tablist" class="overflow-x-auto" style="overflow-x:auto;display:flex"><button role="tab" style="flex:none;width:400px">${LONG.title}</button></div>
    <div class="overflow-x-auto" style="overflow-x:auto"><table><tr><td style="min-width:400px">${LONG.email}</td></tr></table></div>
    <div id="allowed" style="overflow-y:auto"><p style="width:400px">${LONG.property}</p></div>
  </main>`);
  const panes = await page.evaluate(audit, { panes: [], allow: [{ check: "pane-scroll-x", selector: "#allowed" }] });
  expect(panes.blocking.map((f) => `${f.check} ${f.locator}`)).toEqual(["pane-scroll-x main > div:nth-of-type(1)"]);
  expect(LONG_VALUES.filter((value) => JSON.stringify(panes).includes(value))).toEqual([]);
  // An open dialog is the active layer: its sideways body is reported, the page behind it is not.
  await page.setContent(`<div style="width:3000px">${LONG.name}</div><aside style="width:200px"><p style="width:400px">x</p></aside>
    <div role="dialog" style="position:fixed;inset:0 auto 0 0;width:300px;overflow-y:auto"><p style="width:500px">${LONG.thaiName}</p></div>`);
  const layered = await page.evaluate(audit, { panes: [], allow: [] });
  expect(layered.blocking.map((f) => `${f.check} ${f.locator}`)).toEqual(["page-scroll-x document", "pane-scroll-x div[role=dialog]:nth-of-type(2)"]);
});

for (const vp of VIEWPORTS) test.describe(vp.name, () => {
  test.use({ viewport: vp.viewport, hasTouch: vp.hasTouch });
  const desktop = vp.viewport.width >= 1024;

  test("chats: a long queue, then a selected chat", async ({ page }, info) => {
    const run = await open(page, info, vp, "chats", "/tests/browser/chats.html?layout&path=/admin/chats");
    const list = page.getByRole("complementary", { name: "Chat list" });
    await expect(list.locator("[data-session-id]")).toHaveCount(5);
    const panes = [{ name: "chat list", selector: 'aside[aria-label="Chat list"]' }, { name: "selected chat", selector: 'section[aria-label="Selected chat"]' }];
    await run.check("queue", { panes });
    // F-01: the header's actions stay inside the list column, unpainted by the chat beside it.
    for (const label of ["Quality", "SMS follow-up", "Shortcuts"]) {
      const action = list.getByRole("button", { name: label, exact: true });
      if (!(await action.isVisible())) continue;
      const placed = await action.evaluate((el) => {
        const r = el.getBoundingClientRect(), aside = el.closest("aside")!.getBoundingClientRect();
        const hit = document.elementFromPoint(Math.min(r.right, innerWidth) - 3, r.top + r.height / 2);
        return { outside: Math.round(r.right - aside.right), painted: !hit || !el.contains(hit) };
      });
      run.expectExact("queue", "header-action-inside", `chat list header › ${label}`, placed.outside <= 1 && !placed.painted, placed);
    }
    // F-22: on phones the header actions are stretched into full-width rows.
    const widths = await list.evaluate((aside) => Array.from(aside.querySelectorAll("button")).slice(0, 4).filter((b) => b.getBoundingClientRect().width > 1).map((b) => b.getBoundingClientRect().width / aside.clientWidth));
    run.expectExact("queue", "header-action-stretched", "chat list header", Math.max(...widths) < 0.6, { widest: Math.round(Math.max(...widths) * 100) / 100 });
    await list.locator("[data-session-id] > button").first().click();
    if (desktop) await expect(page.getByRole("region", { name: "Selected chat" }).getByRole("textbox").first()).toBeVisible();
    else await expect(page.getByTestId("admin-chat-detail-dialog")).toBeVisible();
    await run.check("chat selected", { panes });
    await run.finish();
  });

  test("checkout: an order line with its stepper and editor", async ({ page }, info) => {
    const run = await open(page, info, vp, "checkout", "/tests/browser/checkout.html?layout&lines=3");
    if (!desktop) await page.locator("[data-admin-bottom-bar]").getByRole("button", { name: /^View order/ }).click();
    const order = desktop ? page.getByRole("complementary", { name: "Order", exact: true }) : page.getByRole("dialog");
    const line = order.locator("li").filter({ has: page.getByRole("group", { name: /^Quantity for / }) }).first();
    await expect(line).toBeVisible();
    await run.check("order");
    const toggle = line.locator("button[aria-expanded]").first();
    await toggle.click();
    await expect(toggle).toHaveAttribute("aria-expanded", "true");
    await run.check("line editor open");
    // F-13: the line's highlight holds its stepper and opened editor.
    await expectRowSurface(run, "line editor open", "order line", line, toggle);
    await run.finish();
  });

  test("checkout orders: a discarded order with Restore", async ({ page }, info) => {
    const run = await open(page, info, vp, "checkout-orders", "/tests/browser/checkout.html?layout&scenario=source-conflict");
    await page.getByRole("button", { name: "Orders", exact: true }).click();
    const dialog = page.getByRole("dialog");
    await dialog.getByRole("radio", { name: "Discarded", exact: true }).click();
    const restore = dialog.getByRole("button", { name: /^Restore Order/ });
    await expect(restore).toBeVisible();
    await run.check("discarded orders");
    // F-18: the row's highlight holds its Restore… button.
    const row = dialog.locator("li").filter({ has: page.getByRole("button", { name: /^Restore Order/ }) });
    await expectRowSurface(run, "discarded orders", "discarded order row", row, row.locator("> button").first());
    await run.finish();
  });

  test("campaigns: a long campaign in the list and in its editor sheet", async ({ page }, info) => {
    const run = await open(page, info, vp, "campaigns", "/tests/browser/marketing-spend.html?layout");
    const search = page.getByRole("searchbox", { name: "Search campaigns" });
    await expect(search).toBeVisible();
    await run.check("list");
    // F-08: the search box keeps its 14rem minimum, or the whole row when that is narrower.
    const field = await search.evaluate((input) => {
      const box = input.parentElement!, row = box.parentElement!;
      const cs = getComputedStyle(row);
      return { width: Math.round(box.getBoundingClientRect().width), row: Math.round(row.clientWidth - parseFloat(cs.paddingLeft) - parseFloat(cs.paddingRight)) };
    });
    run.expectExact("list", "search-min-width", "campaigns search", field.width >= Math.min(224, field.row) - 1, field);
    // F-16: on phones each campaign row's highlight holds its ⋯ menu (wider screens show a table).
    const row = page.getByRole("button", { name: /^Actions for / }).locator("visible=true").first().locator("xpath=ancestor::li[1]");
    if (await row.count()) await expectRowSurface(run, "list", "campaign row", row, row.locator("> button").first());
    await page.getByRole("button", { name: /^High-Season/ }).locator("visible=true").first().click();
    const sheet = page.getByRole("dialog");
    const title = sheet.getByRole("heading").first();
    await expect(title).toBeVisible();
    await run.check("editor sheet open");
    // F-20: exactly one × in the sheet, and the long title's box stays clear of it.
    const close = sheet.locator("[data-slot=sheet-close]");
    run.expectExact("editor sheet open", "one-close-button", "sheet close", (await sheet.getByRole("button", { name: "Close", exact: true }).count()) === 1);
    const overlap = await boxOverlap(title, close);
    run.expectExact("editor sheet open", "close-clear-of-title", "sheet title", overlap?.by === 0, overlap ?? undefined);
    await run.finish();
  });

  test("roster: a week with long staff names", async ({ page }, info) => {
    const run = await open(page, info, vp, "roster", "/tests/browser/staff-roster.html?layout&date=2026-11-09");
    const lunch = page.getByText(/^Lunch 12:00–13:00/).locator("visible=true");
    await expect(lunch.first()).toBeVisible();
    await run.check("week");
    // F-25: the lunch label fits its cell (its text's own width against the label's box).
    const cut = await lunch.evaluateAll((els) => els.map((el) => {
      const range = document.createRange();
      range.selectNodeContents(el);
      return range.getBoundingClientRect().width - el.getBoundingClientRect().width;
    }));
    const by = Math.round(Math.max(...cut) * 10) / 10;
    run.expectExact("week", "label-fits", "roster lunch label", by < TEXT_SLACK, { by, labels: cut.length });
    await run.finish();
  });

  test("staff calendar: appointment chips with their inline action", async ({ page }, info) => {
    await page.clock.setFixedTime(DESK_NOW);
    const run = await open(page, info, vp, "staff-calendar", "/tests/browser/booking-desk.html?layout&view=staff");
    await expect(page.locator("[data-slot=event-calendar-event]").first()).toBeVisible();
    await run.check("today");
    // F-19: a chip's text stays out of the space it reserves for its inline action.
    const actions = await page.locator("[data-slot=event-calendar-action]").locator("visible=true").all();
    let worst = 0;
    for (const action of actions) {
      const overlap = await boxOverlap(action.locator("xpath=..").locator("[data-appointment-chip] span.truncate"), action);
      worst = Math.max(worst, overlap?.by ?? 0);
    }
    run.expectExact("today", "chip-text-clear-of-action", "appointment chip", worst === 0, { by: worst, actions: actions.length });
    await run.finish();
  });

  test("hotel today: the balance-due list", async ({ page }, info) => {
    await page.clock.setFixedTime(DESK_NOW);
    const run = await open(page, info, vp, "hotel-today", "/tests/browser/booking-desk.html?layout");
    const today = page.getByRole("region", { name: "Today" });
    await today.getByRole("button", { name: /^Balance due/ }).click();
    const row = today.locator("#today-list > li").filter({ has: page.getByRole("button", { name: /Take payment/ }) }).first();
    await expect(row).toBeVisible();
    await run.check("balance due open");
    // F-14: the guest row's highlight holds its payment action.
    await expectRowSurface(run, "balance due open", "today guest row", row, row.locator("> button").first());
    await run.finish();
  });

  test("guest header: the booking page under the fixed site header", async ({ page }, info) => {
    const run = await open(page, info, vp, "guest-header", "/tests/browser/guest-booking.html?layout&header=1&path=/booking");
    const header = page.getByRole("banner");
    const heading = page.getByRole("heading", { level: 1 });
    await expect(heading).toBeVisible();
    await run.check("top of page");
    // F-21: the fixed header never covers the top of the page (the first line above the title).
    const [bar, top] = await Promise.all([header.boundingBox(), heading.locator("xpath=../*[1]").boundingBox()]);
    const by = Math.round((bar?.y ?? 0) + (bar?.height ?? 0) - (top?.y ?? 0));
    run.expectExact("top of page", "fixed-header-clear", "site header", by <= 0, { by, header: Math.round(bar?.height ?? 0) });
    await run.finish();
  });

  test("checkout rules: the sale switches", async ({ page }, info) => {
    const run = await open(page, info, vp, "checkout-rules", "/tests/browser/checkout-rules.html?layout&path=/admin/settings&tab=checkoutRules");
    const switches = page.getByTestId("sale-switches").getByRole("radio");
    await expect(switches.first()).toBeVisible();
    await run.check("sale switches");
    // F-27: each switch option ("Managers only") stays on one line.
    const labels = await optionLabels(switches);
    run.expectExact("sale switches", "option-label-one-line", "sale switch option", labels.every((label) => label.lines <= 1), { lines: Math.max(...labels.map((label) => label.lines)) });
    await run.finish();
  });

  test("receipt: the refund form", async ({ page }, info) => {
    const run = await open(page, info, vp, "receipt-refund", "/tests/browser/staff-roles.html?layout&role=manager&scenario=refund");
    await page.getByTestId("receipt-items").getByRole("button", { name: "Refund Thai massage 60" }).click();
    const form = page.getByTestId("receipt-items").getByRole("form", { name: "Refund", exact: true });
    const methods = form.getByRole("radiogroup", { name: "Refund to" }).getByRole("radio");
    await expect(methods.first()).toBeVisible();
    await run.check("refund form open");
    // F-29: every refund method's label fits its column.
    const labels = await optionLabels(methods);
    const over = Math.max(...labels.map((label) => label.over));
    run.expectExact("refund form open", "option-label-fits", "refund method option", over < TEXT_SLACK, { over, options: labels.length });
    await run.finish();
  });
});

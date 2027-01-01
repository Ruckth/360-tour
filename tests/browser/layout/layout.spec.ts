import { expect, test, type Locator, type Page, type TestInfo } from "@playwright/test";
import { DESK_NOW } from "../helpers/desk-taps";
import { audit, type AuditInput } from "./audit";
import { CASES, VIEWPORTS, type CaseName, type Viewport } from "./cases";
import { LayoutRun, boxOverlap, compareExpected, manifestProblems, rowSurface } from "./check-layout";
import { LONG, LONG_VALUES } from "./long-data";

/*
 * The layout suite (plan L1): real screens on their component fixtures in ?layout mode (long data,
 * production fonts), on phones, a tablet and a desktop. Each case runs the geometry check in each
 * state plus one exact check per observed thing. Known bugs are listed in expected-failures.ts;
 * anything else fails.
 */
test.use({
  timezoneId: "Asia/Bangkok",
  // Linux Chromium rounds glyph widths by default. Match macOS for the 1px fit checks.
  launchOptions: { args: ["--font-render-hinting=none"] },
  // Layout reports omit page text. Playwright's own errors may still include synthetic data.
  screenshot: "off",
  trace: "off",
});

const registered: CaseName[] = [];
type Open = (page: Page, info: TestInfo, url: string) => Promise<LayoutRun>;

/**
 * Registers `name` once per viewport it has in CASES. `body` declares the test with `test(...)` on
 * its own line, so the shard planner (which groups by file and line) spreads the cases out.
 */
function layoutCase(name: CaseName, body: (vp: Viewport, open: Open) => void) {
  registered.push(name);
  for (const vp of VIEWPORTS) {
    if (!(CASES[name] as readonly string[]).includes(vp.name)) continue;
    test.describe(vp.name, () => {
      test.use({ viewport: vp.viewport, hasTouch: vp.hasTouch });
      body(vp, async (page, info, url) => {
        await page.goto(url);
        const run = new LayoutRun(page, name, vp, info);
        await run.assertEnvironment();
        return run;
      });
    });
  }
}

/** A SegmentedTabs strip: the only kind of horizontal scroller the admin cases contain. */
const tabStrip = (label: string) => ({ check: "pane-scroll-x" as const, selector: `[role=tablist][aria-label="${label}"]`, reason: "SegmentedTabs scrolls its tabs sideways on purpose, with an edge fade and a More tabs button" });

/** Hover (fine pointers only) and keyboard focus must light one surface that holds the whole row. */
async function expectRowSurface(run: LayoutRun, state: string, locator: string, row: Locator, trigger: Locator) {
  for (const mode of run.coarse ? (["focus"] as const) : (["hover", "focus"] as const)) {
    const surface = await rowSurface(row, trigger, mode);
    run.expectExact(state, `row-surface-${mode}`, locator, surface.ok, surface);
  }
}

/**
 * Per element: whether its text fits exactly (nothing scrolled off, the text inside the content box,
 * 1px tolerance), how many lines it takes, its label, and the identity hints the cases key on. The
 * label is app copy used to name the option; it is never logged.
 */
function measureText(els: Element[]) {
  return els.map((el) => {
    const cs = getComputedStyle(el);
    const range = document.createRange();
    range.selectNodeContents(el);
    const room = el.clientWidth - parseFloat(cs.paddingLeft) - parseFloat(cs.paddingRight);
    const text = range.getBoundingClientRect().width;
    const scrolled = el.scrollWidth - el.clientWidth;
    const cell = el.closest("td[data-row][data-col]");
    return {
      fits: scrolled <= 1 && text <= room + 1,
      over: Math.round((text - room) * 10) / 10,
      scrolled,
      lines: new Set(Array.from(range.getClientRects()).filter((r) => r.width > 0).map((r) => Math.round(r.top))).size,
      label: el.textContent?.trim() ?? "",
      staff: el.closest("[data-staff-id]")?.getAttribute("data-staff-id") ?? null,
      cell: cell ? `${cell.getAttribute("data-row")}:${cell.getAttribute("data-col")}` : null,
      group: el.closest('[data-testid^="switch-"]')?.getAttribute("data-testid") ?? null,
    };
  });
}

// ─── Self-tests: the audit, the row check and the expected list ──────────────────────────────────

async function auditOf(page: Page, html: string, input: AuditInput = {}) {
  await page.setContent(html);
  const result = await page.evaluate(audit, input);
  const body = JSON.stringify(result);
  expect(LONG_VALUES.filter((value) => body.includes(value)).length, "long values in the audit output").toBe(0);
  return { blocking: result.blocking.map((f) => `${f.check} ${f.locator}`), report: result.report.map((f) => f.check), modal: result.modal };
}

test("audit: measures dialogs and scroll bodies; exempts only the listed scroller", async ({ page }) => {
  // F-05's shape: a dialog body as wide as its table. Neither the table inside nor an allow entry exempts the dialog.
  const dialog = `<div role="dialog" aria-modal="true" style="position:fixed;left:0;top:0;width:240px;height:300px;overflow:auto">
    <div style="width:400px">${LONG.name}</div>
    <div class="table-wrap" style="overflow-x:auto"><table><tr><td style="min-width:400px">${LONG.email}</td></tr></table></div></div>`;
  const allowBoth = { allow: [
    { check: "pane-scroll-x" as const, selector: ".table-wrap", reason: "the table scrolls on its own" },
    { check: "pane-scroll-x" as const, selector: "[role=dialog]", reason: "a dialog can't be exempted" },
  ] };
  expect((await auditOf(page, dialog, allowBoth)).blocking).toEqual(["pane-scroll-x div[role=dialog]"]);
  // A responsive overflow class that isn't active at this width exempts nothing.
  const inactive = `<main style="width:300px"><div class="lg:overflow-x-auto" style="overflow-y:auto;height:60px"><p style="width:400px">${LONG.title}</p></div></main>`;
  expect((await auditOf(page, inactive)).blocking).toEqual(["pane-scroll-x main > div"]);
  // A plain photo strip: blocking until listed; once listed, its own box still counts in its parent.
  const strip = (width: string) => `<main style="width:300px"><div role="group" aria-label="Photos" class="strip" style="display:flex;gap:8px;overflow-x:auto;width:${width}">${"<div style='flex:none;width:200px;height:80px'></div>".repeat(3)}</div></main>`;
  const listed = { allow: [{ check: "pane-scroll-x" as const, selector: "[role=group].strip", reason: "a photo strip scrolls sideways" }] };
  expect((await auditOf(page, strip("100%"))).blocking).toEqual(["pane-scroll-x main > div[role=group][aria-label]"]);
  expect((await auditOf(page, strip("100%"), listed)).blocking).toEqual([]);
  expect((await auditOf(page, strip("400px"), listed)).blocking).toEqual(["pane-scroll-x main"]);
});

test("audit: only a modal layer replaces the page; a layer past the edge is reported", async ({ page }) => {
  // An open non-modal menu: the page around it is still checked.
  const menu = `<aside style="width:240px;height:100px;overflow-y:auto"><div style="width:400px">${LONG.property}</div></aside>
    <div role="menu" style="position:fixed;top:0;right:0;width:120px;height:80px"><div role="menuitem" tabindex="0">x</div></div>`;
  expect((await auditOf(page, menu)).blocking).toEqual(["pane-scroll-x aside"]);
  // A modal dialog 20px past the left edge: the page behind is out of scope, and the edge is a report.
  const offEdge = `<aside style="width:240px"><div style="width:400px">${LONG.property}</div></aside>
    <div role="dialog" aria-modal="true" style="position:fixed;left:-20px;top:0;width:300px;height:200px"><button>ok</button></div>`;
  const off = await auditOf(page, offEdge);
  expect(off.blocking).toEqual([]);
  expect(off.report).toEqual(expect.arrayContaining(["layer-off-viewport", "control-off-viewport"]));
  // A modal menu hides the page from assistive tech (aria-hidden or inert, as Radix and Base UI
  // do), but the page is still on screen: it is checked with the menu.
  const spill = `<aside style="width:240px;height:100px;overflow-y:auto"><div style="width:400px">${LONG.property}</div></aside>`;
  const menuOver = (hidden: string) => `<div ${hidden}>${spill}</div>
    <div data-radix-popper-content-wrapper style="position:fixed;top:0;right:0"><div role="menu" style="width:120px;height:80px"><div role="menuitem" tabindex="0">x</div></div></div>`;
  for (const hidden of ['aria-hidden="true" data-aria-hidden="true"', 'aria-hidden="true" data-base-ui-inert', "inert"]) {
    expect(await auditOf(page, menuOver(hidden))).toMatchObject({ blocking: ["pane-scroll-x div:nth-of-type(1) > aside"], modal: false });
  }
  const dialogOver = (hidden: string) => `<div ${hidden}>${spill}</div><div role="dialog" style="position:fixed;top:0;right:0;width:200px;height:100px"><button>ok</button></div>`;
  // A dialog whose page is really hidden is modal, even without aria-modal: the page is out of scope.
  expect(await auditOf(page, dialogOver('aria-hidden="true" data-aria-hidden="true"'))).toMatchObject({ blocking: [], modal: true });
  // A non-modal popover (Base UI marks the page for every popup, without hiding it) is not: the
  // page is still checked.
  expect(await auditOf(page, dialogOver("data-base-ui-inert"))).toMatchObject({ blocking: ["pane-scroll-x div:nth-of-type(1) > aside"], modal: false });
  // Radix never hides a live region or its ancestors: with one in the page root, it hides the root's
  // other children instead. An open select still leaves that page in the check; a dialog doesn't.
  const deep = `<div id="root"><div aria-live="polite"></div><div aria-hidden="true" data-aria-hidden="true">${spill}</div></div>`;
  expect(await auditOf(page, `${deep}<div data-radix-popper-content-wrapper style="position:fixed;top:0;right:0"><div role="listbox" style="width:120px;height:80px"><div role="option" tabindex="0">x</div></div></div>`))
    .toMatchObject({ blocking: ["pane-scroll-x div:nth-of-type(1) > div:nth-of-type(2) > aside"], modal: false });
  expect(await auditOf(page, `${deep}<div role="dialog" style="position:fixed;top:0;right:0;width:200px;height:100px"><button>ok</button></div>`))
    .toMatchObject({ blocking: [], modal: true });
});

test("row surface: one highlight must hold the whole row", async ({ page }) => {
  await page.setContent(`<style>
      .row { display: flex; gap: 8px; width: 420px; margin: 8px }
      .row button { width: 100px; height: 40px; border: 0; background: transparent }
      #split .a:hover, #split:hover .c { background: rgb(220, 220, 220) }
      #split .a:focus-visible, #split:focus-within .c { outline: 2px solid blue }
      #full:hover, #full:focus-within { background: rgb(220, 220, 220) }
      #wrapped:hover .wrap, #wrapped:focus-within .wrap { background: rgb(220, 220, 220) }
      :is(#hole, #group, #strip, #badge):hover, :is(#hole, #group, #strip, #badge):focus-within { background: rgb(220, 220, 220) }
      .group { position: relative; display: flex }
      .white { background: rgb(255, 255, 255) }
    </style>
    <div class="row" id="split"><button class="a">A</button><button>B</button><button class="c">C</button></div>
    <div class="row" id="none"><button class="a">A</button><button>B</button></div>
    <div class="row" id="full"><button class="a">A</button><button>B</button></div>
    <div class="row" id="wrapped"><div class="wrap" style="position:relative;display:flex;gap:8px;width:300px"><button class="a">A</button><button>B</button><button style="position:absolute;left:320px;top:0">X</button></div></div>
    <div class="row" id="hole"><button class="a">A</button><div class="white" style="width:200px;height:40px"><input style="width:120px"></div></div>
    <div class="row" id="group"><button class="a">A</button><div class="group white" role="group"><button>−</button><button>+</button></div></div>
    <div class="row" id="strip"><button class="a">A</button><div class="group" role="group"><button>−</button><button>+</button><div class="white" style="position:absolute;inset:0;pointer-events:none"></div></div></div>
    <div class="row" id="badge"><button class="a">A</button><span style="align-self:center;padding:2px 6px;background:rgb(254, 243, 199)">Paid</span><span style="align-self:center;width:24px;height:24px;border-radius:12px;background:rgb(30, 64, 175)"></span></div>`);
  const ok = async (id: string, mode: "hover" | "focus") => (await rowSurface(page.locator(id), page.locator(`${id} .a`), mode)).ok;
  expect({
    splitHover: await ok("#split", "hover"), splitFocus: await ok("#split", "focus"),
    noneHover: await ok("#none", "hover"), noneFocus: await ok("#none", "focus"),
    fullHover: await ok("#full", "hover"), fullFocus: await ok("#full", "focus"),
    // An action placed outside the lit wrapper.
    wrappedHover: await ok("#wrapped", "hover"), wrappedFocus: await ok("#wrapped", "focus"),
    // Holes: an opaque unlit block round an input, a white stepper group, a white strip laid over
    // the group's buttons. A badge and an avatar beside the controls are no holes.
    holeHover: await ok("#hole", "hover"), holeFocus: await ok("#hole", "focus"),
    groupHover: await ok("#group", "hover"), groupFocus: await ok("#group", "focus"),
    stripHover: await ok("#strip", "hover"), stripFocus: await ok("#strip", "focus"),
    badgeHover: await ok("#badge", "hover"), badgeFocus: await ok("#badge", "focus"),
  }).toEqual({
    splitHover: false, splitFocus: false, noneHover: false, noneFocus: false, fullHover: true, fullFocus: true,
    wrappedHover: false, wrappedFocus: false, holeHover: false, holeFocus: false,
    groupHover: false, groupFocus: false, stripHover: false, stripFocus: false, badgeHover: true, badgeFocus: true,
  });
  // Part names are paths from the row, so two buttons in different wrappers never read alike.
  expect((await rowSurface(page.locator("#group"), page.locator("#group .a"), "hover")).holes).toEqual(["div[role=group]:nth-child(2)"]);
  expect((await rowSurface(page.locator("#strip"), page.locator("#strip .a"), "hover")).holes).toEqual(["div[role=group]:nth-child(2) > div:nth-child(3)"]);
});

test("expected failures: a fixed entry with a failing sibling fails, and duplicates are refused", async ({ page }, info) => {
  const entry = { id: "F-00", case: "checkout-rules", viewports: ["phone-390"], state: "sale switches", check: "option-label-one-line", locator: "sale switch › products/managers" };
  const sibling = { state: "sale switches", check: "option-label-one-line", locator: "sale switch › vouchers/managers" };
  expect(compareExpected("checkout-rules", "phone-390", [sibling], [entry]).map((line) => line.split(":")[0])).toEqual(["new failure", "stale"]);
  expect(compareExpected("checkout-rules", "phone-390", [entry], [entry])).toEqual([]);
  // The whole list, whatever shard runs it: orphan pairs, empty viewport lists, duplicate keys.
  const key = "sale switches · option-label-one-line · sale switch › products/managers";
  expect(manifestProblems([
    { ...entry, case: "gone" },
    { ...entry, case: "a", viewports: ["phone-390"] },
    { ...entry, case: "a", viewports: [] },
    { ...entry, case: "a", viewports: ["phone-360"] },
    { ...entry, case: "a", viewports: ["phone-360"] },
  ], { a: ["phone-360"], b: [] })).toEqual([
    'case "b" runs at no viewport',
    'F-00: no case "gone"',
    'F-00: case "a" doesn\'t run at phone-390',
    `F-00: no viewports: ${key}`,
    `F-00: duplicate entry: a phone-360 ${key}`,
  ]);
  const run = new LayoutRun(page, "checkout-rules", VIEWPORTS[3], info);
  run.expectExact("s", "c", "one option", true);
  expect(() => run.expectExact("s", "c", "one option", false)).toThrow("duplicate observation");
});

test("manifest: every case is registered once and expected-failures.ts names only real pairs", () => {
  expect(manifestProblems()).toEqual([]);
  expect([...registered].sort()).toEqual(Object.keys(CASES).sort());
});

// ─── Cases ───────────────────────────────────────────────────────────────────────────────────────

layoutCase("chats", (vp, open) => test("chats: a long queue, the tools menu, then a selected chat", async ({ page }, info) => {
  const run = await open(page, info, "/tests/browser/chats.html?layout&path=/admin/chats");
  const desktop = vp.viewport.width >= 1024;
  const list = page.getByRole("complementary", { name: "Chat list" });
  await expect(list.locator("[data-session-id]")).toHaveCount(5);
  // The header is the title and one ⋯ button; its tools are in the menu.
  const header = list.getByRole("heading", { name: "Chats", level: 2, exact: true }).locator("xpath=..");
  const more = header.getByRole("button");
  await expect(more).toHaveCount(1);
  await expect(more).toHaveAccessibleName("More chat tools");
  const panes = [{ name: "chat list", selector: 'aside[aria-label="Chat list"]' }, { name: "selected chat", selector: 'section[aria-label="Selected chat"]' }];
  await run.check("queue", { panes });
  const placed = await more.evaluate((el) => {
    const r = el.getBoundingClientRect(), aside = el.closest("aside")!, row = el.parentElement!;
    const hit = document.elementFromPoint(Math.min(r.right, innerWidth) - 3, r.top + r.height / 2);
    return { outside: Math.round(r.right - aside.getBoundingClientRect().right), painted: !hit || !el.contains(hit), share: Math.round((r.width / aside.clientWidth) * 100) / 100, rowOverflow: row.scrollWidth - row.clientWidth };
  });
  // F-01: the header fits its column and ⋯ stays inside it, unpainted by the chat beside it.
  run.expectExact("queue", "header-action-inside", "chat list header › More chat tools", placed.outside <= 1 && !placed.painted && placed.rowOverflow <= 1, placed);
  // F-22: and ⋯ keeps its own width rather than stretching into a full-width row.
  run.expectExact("queue", "header-action-stretched", "chat list header › More chat tools", placed.share < 0.6, placed);
  if (vp.hasTouch) {
    // F-22: on touch No reply needed is always shown. It stays a 44px target, and a short guest name
    // (Somchai P.) still fits beside the waiting time instead of being cut to "Somc…".
    const row = await list.locator('[data-session-id="chat-somchai"]').evaluate((el) => {
      const name = el.querySelector(":scope > a > span:first-child > span[title]")!;
      const timer = name.nextElementSibling!.getBoundingClientRect();
      const action = el.querySelector(':scope > button[aria-label^="No reply needed"]')!.getBoundingClientRect();
      return { nameCut: name.scrollWidth - name.clientWidth, gap: Math.round(timer.left - name.getBoundingClientRect().right), actionWidth: Math.round(action.width), actionHeight: Math.round(action.height) };
    });
    run.expectExact("queue", "row-name-fits", "chat row › chat-somchai › name", row.nameCut <= 0 && row.gap >= 0, row);
    run.expectExact("queue", "row-action-target", "chat row › chat-somchai › No reply needed", row.actionWidth >= 44 && row.actionHeight >= 44, row);
  }
  // Shortcuts is a keyboard aid offered with a fine pointer only.
  await more.click();
  const menu = page.getByRole("menu", { name: "More chat tools" });
  await expect(menu.getByRole("menuitem")).toHaveText(vp.hasTouch ? ["Chat quality", "SMS follow-up"] : ["Chat quality", "SMS follow-up", "Shortcuts"]);
  await run.check("tools menu open", { panes });
  await page.keyboard.press("Escape");
  await expect(menu).toBeHidden();
  await expect(more).toBeFocused();
  await list.locator("[data-session-id] > a").first().click();
  if (desktop) await expect(page.getByRole("region", { name: "Selected chat" }).getByRole("textbox").first()).toBeVisible();
  else await expect(page.getByTestId("admin-chat-detail-dialog")).toBeVisible();
  await run.check("chat selected", { panes });
  await run.finish();
}));

layoutCase("checkout", (vp, open) => test("checkout: an order line with its stepper and editor", async ({ page }, info) => {
  const run = await open(page, info, "/tests/browser/checkout.html?layout&lines=3");
  // From a tablet held upright on, the order stands beside the products.
  const desktop = vp.viewport.width >= 768;
  if (!desktop) await page.locator("[data-admin-bottom-bar]").getByRole("button", { name: /^View order/ }).click();
  const order = desktop ? page.getByRole("complementary", { name: "Order", exact: true }) : page.getByRole("dialog");
  const line = order.locator("li").filter({ has: page.getByRole("group", { name: /^Quantity for / }) }).first();
  await expect(line).toBeVisible();
  await run.check("order");
  const toggle = line.locator("button[aria-expanded]").first();
  await toggle.click();
  await expect(toggle).toHaveAttribute("aria-expanded", "true");
  await run.check("line editor open");
  // A tap in the side inset beside the opened editor lands on the editor's band and keeps it open.
  const detail = line.locator("[data-slot=row-detail]");
  await detail.scrollIntoViewIfNeeded();
  const [rowBox, detailBox] = [(await line.boundingBox())!, (await detail.boundingBox())!];
  const gutter = { x: rowBox.x + 4, y: detailBox.y + Math.min(24, detailBox.height / 2) };
  if (vp.hasTouch) await page.touchscreen.tap(gutter.x, gutter.y);
  else await page.mouse.click(gutter.x, gutter.y);
  await expect(toggle).toHaveAttribute("aria-expanded", "true");
  // F-13: one highlight holds the line's toggle, stepper and opened editor.
  await expectRowSurface(run, "line editor open", "order line", line, toggle);
  await run.finish();
}));

layoutCase("checkout-orders", (_vp, open) => test("checkout orders: a discarded order with Restore", async ({ page }, info) => {
  const run = await open(page, info, "/tests/browser/checkout.html?layout&scenario=source-conflict");
  await page.getByRole("button", { name: "Orders", exact: true }).click();
  const dialog = page.getByRole("dialog");
  await dialog.getByRole("radio", { name: "Discarded", exact: true }).click();
  const row = dialog.locator("li").filter({ has: page.getByRole("button", { name: /^Restore Order/ }) });
  await expect(row).toHaveCount(1);
  await run.check("discarded orders");
  // F-18: one highlight holds the row and its Restore… button.
  await expectRowSurface(run, "discarded orders", "discarded order row", row, row.locator("[data-slot=row-action]"));
  await run.finish();
}));

layoutCase("campaigns", (vp, open) => test("campaigns: a long campaign in the list and in its editor sheet", async ({ page }, info) => {
  const run = await open(page, info, "/tests/browser/marketing-spend.html?layout");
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
  // F-16: phones list campaigns as rows (one in this fixture), wider screens as a table.
  const rows = page.getByRole("button", { name: /^Actions for / }).locator("visible=true").locator("xpath=ancestor::li[1]");
  await expect(rows).toHaveCount(vp.viewport.width < 768 ? 1 : 0);
  if (vp.viewport.width < 768) await expectRowSurface(run, "list", "campaign row", rows, rows.locator("[data-slot=row-action]"));
  await page.getByRole("button", { name: /^High-Season/ }).locator("visible=true").first().click();
  const sheet = page.getByRole("dialog");
  const title = sheet.getByRole("heading").first();
  await expect(title).toBeVisible();
  await run.check("editor sheet open");
  // F-16: one highlight holds a spend row and its ⋯.
  const spend = sheet.getByRole("list", { name: /^Spend for / }).locator("> li").first();
  await expectRowSurface(run, "editor sheet open", "spend row", spend, spend.locator("[data-slot=row-action]"));
  // F-20: exactly one × in the sheet, and the long title's box stays clear of it.
  const close = sheet.locator("[data-slot=sheet-close]");
  run.expectExact("editor sheet open", "one-close-button", "sheet close", (await sheet.getByRole("button", { name: "Close", exact: true }).count()) === 1);
  const overlap = await boxOverlap(title, close);
  run.expectExact("editor sheet open", "close-clear-of-title", "sheet title", overlap?.by === 0, overlap ?? undefined);
  await run.finish();
}));

layoutCase("stock-access", (vp, open) => test("stock access: long staff grants in the branch stock access sheet", async ({ page }, info) => {
  const run = await open(page, info, "/tests/browser/stock-access.html?layout");
  const sheet = page.getByRole("dialog");
  const grants = sheet.getByRole("region", { name: "Staff stock grants" });
  // Phones list each staff member as a card of switches, wider screens as a staff × role table.
  const phone = vp.viewport.width < 640;
  await expect(grants.getByRole(phone ? "switch" : "checkbox")).toHaveCount(8 * 5);
  const table = 'section[aria-label="Staff stock grants"] > .overflow-x-auto';
  await run.check("sheet open", { allow: [{ check: "pane-scroll-x", selector: table, reason: "the staff × role table scrolls sideways inside its own wrapper" }] });
  // F-05: the body scrolls down only, and the table scrolls inside its wrapper, within the body.
  const body = await grants.evaluate((section, selector) => {
    const scroller = section.parentElement!, wrapper = section.ownerDocument.querySelector(selector);
    const inner = scroller.getBoundingClientRect().right - parseFloat(getComputedStyle(scroller).paddingRight);
    return {
      by: scroller.scrollWidth - scroller.clientWidth,
      table: wrapper && wrapper.getClientRects().length > 0
        ? { overflowX: getComputedStyle(wrapper).overflowX, past: Math.round(wrapper.getBoundingClientRect().right - inner), reach: wrapper.scrollWidth - Math.round(wrapper.querySelector("table")!.getBoundingClientRect().width) }
        : null,
    };
  }, table);
  run.expectExact("sheet open", "body-scroll-x", "sheet body", body.by <= 1, { by: body.by });
  if (!phone) run.expectExact("sheet open", "table-scrolls-inside", "staff grants table", body.table?.overflowX === "auto" && body.table.past <= 1 && body.table.reach >= -1, body.table ?? undefined);
  // F-20: one × beside the long title, never under it.
  run.expectExact("sheet open", "one-close-button", "sheet close", (await sheet.getByRole("button", { name: "Close", exact: true }).count()) === 1);
  const overlap = await boxOverlap(sheet.getByRole("heading").first(), sheet.locator("[data-slot=sheet-close]"));
  run.expectExact("sheet open", "close-clear-of-title", "sheet title", overlap?.by === 0, overlap ?? undefined);
  await run.finish();
}));

layoutCase("marketing-nav", (vp, open) => test("marketing nav: the current section in view, with a scroll cue only when the links overflow", async ({ page }, info) => {
  const url = (section: string) => `/tests/browser/marketing-nav.html?layout&path=/admin/marketing/${section}`;
  const nav = page.getByRole("navigation", { name: "Marketing pages" });
  const allow = [{ check: "pane-scroll-x" as const, selector: 'nav[aria-label="Marketing pages"] ul', reason: "the section links scroll sideways on purpose, with an edge fade and a More pages button" }];
  // The strip and where one link sits in it, against the edge fades (1rem left, 2rem right), which
  // cover only a side with links hidden past it.
  const measure = (link: string) => nav.evaluate((el, selector) => {
    const list = el.querySelector("ul")!, item = list.querySelector(selector)!;
    const row = list.getBoundingClientRect(), tab = item.getBoundingClientRect();
    const hiddenLeft = list.scrollLeft > 1, hiddenRight = list.scrollWidth - list.clientWidth - list.scrollLeft > 1;
    const left = row.left + (hiddenLeft ? 16 : 0), right = row.right - (hiddenRight ? 32 : 0);
    const more = el.querySelector<HTMLElement>('button[aria-label="More pages"]');
    return {
      overflow: list.scrollWidth > list.clientWidth + 1,
      fade: getComputedStyle(list).maskImage !== "none",
      more: Boolean(more?.checkVisibility()),
      clear: { left: Math.round(tab.left - left), right: Math.round(right - tab.right) },
    };
  }, link);
  const clearOfFades = (strip: Awaited<ReturnType<typeof measure>>) => strip.clear.left >= -1 && strip.clear.right >= -1;
  let run: LayoutRun | undefined;
  // The first, a middle and the last section current.
  for (const section of ["dashboard", "campaigns", "affiliates"]) {
    if (run) await page.goto(url(section));
    else run = await open(page, info, url(section));
    await expect(nav.getByRole("link")).toHaveCount(6);
    await expect(nav.locator(`a[aria-current="page"][href$="/${section}"]`)).toHaveCount(1);
    const state = `${section} current`;
    await run.check(state, { allow });
    const strip = await measure('[aria-current="page"]');
    // Six links overflow a phone, or the case stops testing the scroll cue.
    if (vp.viewport.width < 768) expect(strip.overflow, "the section links overflow on phones").toBe(true);
    // F-23: the current section's link is in view, clear of the fades, whichever section it is.
    run.expectExact(state, "current-link-in-view", "marketing nav › current section", clearOfFades(strip), strip);
    // F-23: links past the edge show a fade and the More pages button; links that fit show neither.
    run.expectExact(state, "scroll-cue-when-overflowing", "marketing nav", strip.overflow ? strip.fade && strip.more : !strip.fade && !strip.more, strip);
    if (section !== "dashboard") continue;
    // Every link is in the Tab order. Tab through them all and Shift+Tab back: on phones each one
    // past an edge lands clear of the fades, not barely in view.
    const ids = ["dashboard", "profitability", "campaigns", "links", "coupons", "affiliates"];
    const steps = [...ids.map((id) => ["Tab", id] as const), ...ids.slice(0, -1).reverse().map((id) => ["Shift+Tab", id] as const)];
    for (const [key, target] of steps) {
      await page.keyboard.press(key);
      await expect(nav.locator(`a[href$="/${target}"]`)).toBeFocused();
      const focused = await measure(":focus");
      run.expectExact(state, "focused-link-in-view", `marketing nav › ${key} to ${target}`, clearOfFades(focused), focused);
    }
  }
  // With referrals to decide, Affiliates carries a count badge: the page stays the screen's width.
  await page.goto(`${url("dashboard")}&scenario=badge`);
  await expect(nav.locator('[data-slot="count-badge"]')).toBeVisible();
  await run!.check("count badge showing", { allow });
  await run!.finish();
}));

layoutCase("roster", (_vp, open) => test("roster: a week with long staff names", async ({ page }, info) => {
  const run = await open(page, info, "/tests/browser/staff-roster.html?layout&date=2026-11-09");
  const lunch = page.getByText(/^Lunch 12:00–13:00/).locator("visible=true");
  await expect(lunch.first()).toBeVisible();
  await run.check("week", { allow: [tabStrip("Staff bookings sections")] });
  // F-25: each staff member's lunch label fits exactly: on phones and the tablet one per staff card
  // (the day shown), on desktop the first day's cell of each staff row.
  const labels = (await lunch.evaluateAll(measureText)).filter((label) => label.staff !== null || label.cell?.endsWith(":0"));
  expect(labels.length, "lunch labels: one per staff member").toBe(3);
  for (const label of labels) {
    const who = label.staff !== null && /^[\w-]{1,40}$/.test(label.staff) ? `card ${label.staff}` : `cell ${label.cell}`;
    run.expectExact("week", "label-fits", `roster lunch label › ${who}`, label.fits, { over: label.over, scrolled: label.scrolled });
  }
  await run.finish();
}));

/** Time-grid chips with an inline action, per viewport (phones show an agenda, whose actions sit in their own column). */
const CHIPS_WITH_ACTION: Record<Viewport["name"], number> = { "phone-360": 0, "phone-390": 0, "tablet-768": 2, "desktop-1280": 2 };

layoutCase("staff-calendar", (vp, open) => test("staff calendar: appointment chips with their inline action", async ({ page }, info) => {
  await page.clock.setFixedTime(DESK_NOW);
  const run = await open(page, info, "/tests/browser/booking-desk.html?layout&view=staff");
  await expect(page.locator("[data-slot=event-calendar-event]").first()).toBeVisible();
  const actions = page.locator("div:has(> [data-slot=event-calendar-event] [data-appointment-chip]) > [data-slot=event-calendar-action]").locator("visible=true");
  await expect(actions).toHaveCount(CHIPS_WITH_ACTION[vp.name]);
  await run.check("today", { allow: [tabStrip("Staff bookings sections")] });
  // F-19: per appointment (named by its start time), the chip's painted text stays clear of the
  // space it reserves for its inline action.
  const chips = await actions.evaluateAll((els) => els.map((action) => {
    const host = action.parentElement!;
    const chip = host.querySelector("[data-appointment-chip]");
    const a = action.getBoundingClientRect();
    let by = 0;
    const walker = chip ? document.createTreeWalker(chip, NodeFilter.SHOW_TEXT) : null;
    for (let node = walker?.nextNode(); node; node = walker!.nextNode()) {
      if (!node.textContent?.trim()) continue;
      const range = document.createRange();
      range.selectNodeContents(node);
      const r = range.getBoundingClientRect();
      let left = r.left, right = r.right;
      // Only the painted part: clip to each ancestor up to the chip's host that hides overflow.
      for (let p = node.parentElement; p && p !== host.parentElement; p = p.parentElement) {
        if (getComputedStyle(p).overflowX === "visible") continue;
        const c = p.getBoundingClientRect();
        left = Math.max(left, c.left);
        right = Math.min(right, c.right);
      }
      const ix = Math.min(right, a.right) - Math.max(left, a.left);
      const iy = Math.min(r.bottom, a.bottom) - Math.max(r.top, a.top);
      if (ix > 1 && iy > 1) by = Math.max(by, ix);
    }
    // The first HH:mm in the chip is its start time (text nodes run together, so no word boundaries).
    return { start: chip?.textContent?.match(/\d{2}:\d{2}/)?.[0] ?? null, by: Math.round(by) };
  }));
  for (const chip of chips) {
    expect(chip.start, "each action belongs to a chip with a start time").not.toBeNull();
    run.expectExact("today", "chip-text-clear-of-action", `appointment ${chip.start}`, chip.by === 0, { by: chip.by });
  }
  // F-28: from sm up, New appointment shares its line with the view switch, never alone on a row.
  if (vp.viewport.width >= 640) {
    const toolbar = page.getByTestId("calendar-toolbar");
    const [action, views] = await Promise.all([
      toolbar.getByRole("button", { name: "New appointment" }).locator("visible=true").boundingBox(),
      toolbar.getByRole("radiogroup", { name: "Calendar view" }).locator("visible=true").boundingBox(),
    ]);
    if (!action || !views) throw new Error("the toolbar shows New appointment and the view switch");
    const apart = Math.round(Math.abs(action.y + action.height / 2 - (views.y + views.height / 2)));
    run.expectExact("today", "action-beside-group", "calendar toolbar › New appointment", apart <= 2, { apart });
  }
  await run.finish();
}));

layoutCase("hotel-today", (_vp, open) => test("hotel today: the balance-due list", async ({ page }, info) => {
  await page.clock.setFixedTime(DESK_NOW);
  const run = await open(page, info, "/tests/browser/booking-desk.html?layout");
  const today = page.getByRole("region", { name: "Today" });
  // F-17: the four numbers are plain words on one line, never squeezed boxes.
  const tiles = today.locator("button[aria-controls=today-list]");
  await expect(tiles).toHaveCount(4);
  await expect(tiles.last()).toBeEnabled();
  const perRow = await tiles.evaluateAll((els) => {
    const tops = els.map((el) => Math.round(el.getBoundingClientRect().top));
    return [...new Set(tops)].map((top) => tops.filter((t) => t === top).length).join("+");
  });
  run.expectExact("tiles", "tiles-per-row", "today tiles", perRow === "4", { perRow });
  await today.getByRole("button", { name: /^Balance due/ }).click();
  const row = today.locator("#today-list > li").filter({ has: page.getByRole("button", { name: /Take payment/ }) }).first();
  await expect(row).toBeVisible();
  await run.check("balance due open");
  // F-14: one highlight holds the guest row and its payment action.
  await expectRowSurface(run, "balance due open", "today guest row", row, row.locator("[data-slot=row-action]"));
  await run.finish();
}));

layoutCase("hotel-agenda", (_vp, open) => test("hotel agenda: a long stay guest beside the balance", async ({ page }, info) => {
  await page.clock.setFixedTime(DESK_NOW);
  const run = await open(page, info, "/tests/browser/booking-desk.html?layout");
  await expect(page.locator("[data-slot=event-calendar-agenda-view]")).toBeVisible();
  await run.check("list");
  // The balance column keeps its width beside a long guest name: its badge stays clear of the name
  // and the amount stays on one line ("due" may wrap). The guest is found in the page, never printed.
  const row = await page.locator("[data-slot=event-calendar-event]").evaluateAll((events, name) => {
    const event = events.find((el) => el.textContent?.includes(name) && el.querySelector(".money"));
    if (!event) return null;
    const amount = event.querySelector(".money")!, side = amount.parentElement!, guest = side.previousElementSibling!;
    const range = document.createRange();
    range.selectNodeContents(amount.firstChild!);
    const lines = new Set(Array.from(range.getClientRects()).filter((r) => r.width > 0).map((r) => Math.round(r.top))).size;
    return { lines, gap: Math.round(side.lastElementChild!.getBoundingClientRect().left - guest.getBoundingClientRect().right) };
  }, LONG.name);
  expect(row, "the hotel list shows the long stay guest with a balance").not.toBeNull();
  run.expectExact("list", "badge-clear-of-guest", "hotel agenda › long guest", row!.gap >= 0, { gap: row!.gap });
  run.expectExact("list", "amount-one-line", "hotel agenda › long guest", row!.lines === 1, { lines: row!.lines });
  await run.finish();
}));

layoutCase("admin-today", (_vp, open) => test("admin today: an arrival with its customer link", async ({ page }, info) => {
  const run = await open(page, info, "/tests/browser/admin-rows.html?layout&part=today");
  const row = page.getByRole("region", { name: "Arrivals" }).locator("li").filter({ has: page.getByRole("link", { name: /^View customer/ }) });
  await expect(row).toHaveCount(1);
  await run.check("arrivals");
  // F-15: one highlight holds the arrival and its View customer link.
  await expectRowSurface(run, "arrivals", "arrival row", row, row.locator("[data-slot=row-action]"));
  await run.finish();
}));

layoutCase("profit-cards", (_vp, open) => test("profit cards: net profit with unconfirmed months", async ({ page }, info) => {
  const run = await open(page, info, "/tests/browser/admin-rows.html?layout&part=profit");
  const months = page.getByRole("list", { name: "Unconfirmed monthly accounts" });
  await expect(months.getByRole("button")).toHaveCount(1);
  await run.check("overview");
  // Each figure takes one line: the ↗ arrow shares the name's line, not the figure's.
  const figures = { revenue: "฿1,250,000", "service COGS": "฿460,000", "gross profit": "฿640,000", LTV: "฿18,500", CAC: "฿2,400" };
  for (const [figure, value] of Object.entries(figures)) {
    const lines = await valueLines(page.locator("body"), value);
    run.expectExact("overview", "figure-one-line", `profit card › ${figure}`, lines.length > 0 && lines.every((n) => n === 1), { lines });
  }
  // N-4: one highlight holds the net profit link and its month buttons.
  const card = months.locator("xpath=ancestor::*[@data-slot='row'][1]");
  await expectRowSurface(run, "overview", "net profit card", card, card.locator("[data-slot=row-action]"));
  await run.finish();
}));

/** How many lines each occurrence of `value` in `scope`'s text takes (a price must take one). */
const valueLines = (scope: Locator, value: string) => scope.evaluate((root, text) => {
  const lines: number[] = [];
  const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
  for (let node = walker.nextNode(); node; node = walker.nextNode()) {
    for (let at = node.textContent!.indexOf(text); at >= 0; at = node.textContent!.indexOf(text, at + 1)) {
      const range = document.createRange();
      range.setStart(node, at);
      range.setEnd(node, at + text.length);
      lines.push(new Set(Array.from(range.getClientRects()).filter((r) => r.width > 0).map((r) => Math.round(r.top))).size);
    }
  }
  return lines;
}, value);

layoutCase("use-credit", (_vp, open) => test("use credit: large amounts at enlarged text", async ({ page }, info) => {
  // ฿999,999.99 available and applied, with 24px root text: each amount stays in one piece, and
  // the applied amount drops to its own line rather than pushing the row out.
  const run = await open(page, info, "/tests/browser/checkout-parts.html?layout&part=use-credit&fontSize=24");
  const row = page.getByTestId("use-credit");
  await expect(row).toBeVisible();
  // The amount fits at this size either way, so check the money rule directly: it opts out of the body's word breaking.
  await expect(row).toHaveCSS("overflow-wrap", "break-word");
  await expect(row.locator(".tabular-nums")).toHaveCSS("overflow-wrap", "normal");
  for (const state of ["unchecked", "checked"] as const) {
    if (state === "checked") await row.getByRole("checkbox").check();
    await run.check(state);
    const lines = await valueLines(row, "฿999,999.99");
    run.expectExact(state, "amount-one-line", "use credit amounts", lines.length === (state === "checked" ? 2 : 1) && lines.every((n) => n === 1), { lines });
    const spill = await row.evaluate((label) => Math.round(Math.max(...Array.from(label.children, (child) => child.getBoundingClientRect().right)) - label.getBoundingClientRect().right));
    run.expectExact(state, "content-inside", "use credit row", spill <= 0, { spill });
  }
  await run.finish();
}));

layoutCase("return-lots", (_vp, open) => test("return lots: a long lot code beside its quantity", async ({ page }, info) => {
  const run = await open(page, info, "/tests/browser/checkout-parts.html?layout&part=return-lots");
  const inputs = page.getByRole("spinbutton");
  await expect(inputs).toHaveCount(2);
  await run.check("partial return");
  // Each lot's code and details stay clear of its quantity field.
  for (const [index, lot] of ["long code", "short code"].entries()) {
    const gap = await inputs.nth(index).evaluate((input) => {
      const label = input.closest("div.flex")!.firstElementChild!;
      return Math.round(input.getBoundingClientRect().left - label.getBoundingClientRect().right);
    });
    run.expectExact("partial return", "label-clear-of-field", `return lot › ${lot}`, gap >= 0, { gap });
  }
  await run.finish();
}));

layoutCase("account-settings", (_vp, open) => test("account settings: a 254-character email and a long name", async ({ page }, info) => {
  const run = await open(page, info, "/tests/browser/layout-values.html?layout&part=account&path=/account/settings");
  const settings = page.getByTestId("account-settings");
  const change = settings.getByRole("button", { name: "Change your name" });
  await expect(change).toBeVisible();
  await expect(settings.getByRole("button", { name: "Turn on offers by Phone or SMS" })).toBeVisible();
  await run.check("profile");
  // F-02: the email and the name wrap inside the profile column, the Change button stays in it, and
  // beside the offers column (md and up) the profile column stays clear of it. Values are found in
  // the page and never printed.
  const placed = await settings.evaluate((root, values) => {
    const profile = root.querySelector("section[aria-labelledby=st-profile]")!, offers = root.querySelector("section[aria-labelledby=st-consent]")!;
    const p = profile.getBoundingClientRect(), o = offers.getBoundingClientRect();
    const spill = (r: DOMRect) => Math.round(Math.max(r.right - p.right, p.left - r.left));
    const text = values.map((value) => {
      const walker = document.createTreeWalker(profile, NodeFilter.SHOW_TEXT);
      for (let node = walker.nextNode(); node; node = walker.nextNode()) {
        if (node.textContent !== value) continue;
        const range = document.createRange();
        range.selectNodeContents(node);
        return spill(range.getBoundingClientRect());
      }
      return null;
    });
    const button = profile.querySelector("button[aria-label]")!.getBoundingClientRect();
    return { text, button: spill(button), overlap: Math.abs(p.top - o.top) < 1 ? Math.round(p.right - o.left) : null };
  }, [LONG.maxEmail, LONG.name]);
  for (const [index, value] of (["email", "name"] as const).entries()) {
    const by = placed.text[index];
    expect(by, `the profile shows the long ${value}`).not.toBeNull();
    run.expectExact("profile", "value-inside-column", `account profile › ${value}`, by! <= 1, { by });
  }
  run.expectExact("profile", "control-inside-column", "account profile › change name", placed.button <= 1, { by: placed.button });
  run.expectExact("profile", "columns-clear", "account profile column", (placed.overlap ?? 0) <= 0, { overlap: placed.overlap });
  await run.finish();
}));

layoutCase("settings-team", (_vp, open) => test("settings team: the owner's subtitles", async ({ page }, info) => {
  const run = await open(page, info, "/tests/browser/staff-roles.html?layout&view=settings&tab=team&path=/admin/settings");
  const subtitles = page.locator("p").filter({ hasText: "Managed outside this screen" });
  await expect(subtitles).toHaveCount(2);
  await run.check("team", { allow: [tabStrip("Settings sections")] });
  // F-26: the subtitle's words wrap whole; only the email in front of them may break where it must.
  const rows = await subtitles.evaluateAll((els) => els.map((p) => {
    let split = 0;
    const walker = document.createTreeWalker(p, NodeFilter.SHOW_TEXT);
    for (let node = walker.nextNode(); node; node = walker.nextNode()) {
      if (!node.textContent!.includes("Managed")) continue;
      for (const word of node.textContent!.matchAll(/[^\s·]+/g)) {
        const range = document.createRange();
        range.setStart(node, word.index);
        range.setEnd(node, word.index + word[0].length);
        if (new Set(Array.from(range.getClientRects()).filter((r) => r.width > 0).map((r) => Math.round(r.top))).size > 1) split += 1;
      }
    }
    return { list: p.closest("[data-testid=owner-recovery-row]") ? "owners and recovery" : "people", split };
  }));
  for (const row of rows) run.expectExact("team", "words-whole", `owner subtitle › ${row.list}`, row.split === 0, { split: row.split });
  await run.finish();
}));

/**
 * Where `text` (found in `control`, never printed) is cut: whether the box that holds it overflows,
 * whether that box can draw an ellipsis (text-overflow on a block, not a flex or grid box), and how
 * far the box runs past the control's padding when it is an inner one.
 */
const cutLabel = (control: Locator, text: string) => control.evaluate((root, value) => {
  const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
  let node = walker.nextNode();
  while (node && !node.textContent!.includes(value)) node = walker.nextNode();
  const box = node?.parentElement;
  if (!box) return null;
  const cs = getComputedStyle(box), rs = getComputedStyle(root);
  const inner = root.getBoundingClientRect().right - parseFloat(rs.paddingRight) - parseFloat(rs.borderRightWidth);
  return {
    cut: box.scrollWidth > box.clientWidth + 1,
    ellipsis: cs.textOverflow === "ellipsis" && cs.overflowX !== "visible" && !/flex|grid/.test(cs.display),
    spill: box === root ? 0 : Math.round(box.getBoundingClientRect().right - inner),
  };
}, text);
const cutShows = (label: Awaited<ReturnType<typeof cutLabel>>) => label !== null && (!label.cut || label.ellipsis) && label.spill <= 1;

layoutCase("coupon-chip", (_vp, open) => test("coupon chip: a long code in a campaign's coupon row", async ({ page }, info) => {
  const run = await open(page, info, "/tests/browser/layout-values.html?layout&part=coupon");
  const chip = page.getByRole("list", { name: "Coupons" }).locator("li > span").first();
  await expect(chip).toBeVisible();
  await run.check("coupon row");
  // N-2: the chip stays in its row, and the cut code ends in an ellipsis inside the chip's padding.
  const label = await cutLabel(chip, LONG.token);
  run.expectExact("coupon row", "label-ellipsis", "coupon chip", cutShows(label), label ?? undefined);
  await run.finish();
}));

layoutCase("stock-activity", (_vp, open) => test("stock activity: a long staff filter", async ({ page }, info) => {
  const run = await open(page, info, "/tests/browser/layout-values.html?layout&part=stock&path=/admin/stock/activity");
  // The staff filter is the first popover trigger in the filter row (named by its value once set).
  const staff = page.locator("button[aria-haspopup=dialog]").first();
  await expect(staff).toHaveText("Staff");
  await staff.click();
  await page.getByRole("textbox", { name: "Staff name or email" }).fill(LONG.email);
  await page.keyboard.press("Escape");
  await expect(page.getByRole("textbox", { name: "Staff name or email" })).toBeHidden();
  await run.check("staff filter set");
  // N-3: the filter button keeps its width, and the cut value ends in an ellipsis inside its padding.
  const label = await cutLabel(staff, LONG.email);
  run.expectExact("staff filter set", "label-ellipsis", "stock activity › staff filter", cutShows(label), label ?? undefined);
  await run.finish();
}));

layoutCase("guest-header", (_vp, open) => test("guest header: the booking page under the fixed site header", async ({ page }, info) => {
  const run = await open(page, info, "/tests/browser/guest-booking.html?layout&header=1&path=/booking");
  const header = page.getByRole("banner");
  const heading = page.getByRole("heading", { level: 1 });
  await expect(heading).toBeVisible();
  await run.check("top of page");
  // The fixed header never covers the top of the page (the first line above the title).
  const [bar, top] = await Promise.all([header.boundingBox(), heading.locator("xpath=../*[1]").boundingBox()]);
  if (!bar || !top) throw new Error("the site header and the page top must both be on screen");
  const by = Math.round(bar.y + bar.height - top.y);
  run.expectExact("top of page", "fixed-header-clear", "site header", by <= 0, { by, header: Math.round(bar.height) });
  await run.finish();
}));

/** Sale switch options by label (app copy), as SwitchState values. */
const SWITCH_OPTION: Record<string, string> = { Off: "off", "Managers only": "managers", Everyone: "everyone" };

layoutCase("checkout-rules", (_vp, open) => test("checkout rules: the sale switches", async ({ page }, info) => {
  const run = await open(page, info, "/tests/browser/checkout-rules.html?layout&path=/admin/settings&tab=checkoutRules");
  const rows = page.getByTestId("sale-switches").locator('li[data-testid^="switch-"]');
  await expect(rows).toHaveCount(6);
  const options = rows.getByRole("radio");
  await expect(options).toHaveCount(18);
  await run.check("sale switches", { allow: [tabStrip("Settings sections")] });
  // F-27: each option of each switch stays on one line.
  for (const option of await options.evaluateAll(measureText)) {
    const value = SWITCH_OPTION[option.label];
    if (!value || !option.group) throw new Error("a sale switch option has an unknown label or row");
    run.expectExact("sale switches", "option-label-one-line", `sale switch › ${option.group.slice("switch-".length)}/${value}`, option.lines <= 1, { lines: option.lines });
  }
  await run.finish();
}));

/** Refund methods by label (app copy), as refund method values. */
const REFUND_METHOD: Record<string, string> = { Cash: "cash", PromptPay: "promptpay", Card: "card", Transfer: "transfer", Other: "other" };

layoutCase("receipt-refund", (vp, open) => test("receipt: the refund form", async ({ page }, info) => {
  const run = await open(page, info, "/tests/browser/staff-roles.html?layout&role=manager&scenario=refund");
  await page.getByTestId("receipt-items").getByRole("button", { name: "Refund Thai massage 60" }).click();
  const form = page.getByTestId("receipt-items").getByRole("form", { name: "Refund", exact: true });
  const methods = form.getByRole("radiogroup", { name: "Refund to" }).getByRole("radio");
  await expect(methods).toHaveCount(5);
  await run.check("refund form open");
  // F-29: each refund method's label fits its column exactly.
  for (const method of await methods.evaluateAll(measureText)) {
    const value = REFUND_METHOD[method.label];
    if (!value) throw new Error("a refund method has an unknown label");
    run.expectExact("refund form open", "option-label-fits", `refund method › ${value}`, method.fits, { over: method.over, scrolled: method.scrolled });
  }
  // L4b: on touch each method is a 44px target, also in its two-column phone layout.
  if (vp.hasTouch) {
    const sized = await methods.evaluateAll((els) => els.map((el) => ({ label: el.textContent?.trim() ?? "", height: Math.round(el.getBoundingClientRect().height * 10) / 10 })));
    for (const method of sized) run.expectExact("refund form open", "touch-height", `refund method › ${REFUND_METHOD[method.label]}`, method.height >= 44, { height: method.height });
  }
  await run.finish();
}));

layoutCase("settings-email", (_vp, open) => test("settings email: the expanded email preview", async ({ page }, info) => {
  const run = await open(page, info, "/tests/browser/checkout-rules.html?layout&path=/admin/settings&tab=email");
  const allow = [tabStrip("Settings sections")];
  // Named from the page's own anchors: its "Settings" heading and the Email tab's panel.
  const panes = [
    { name: "settings page", selector: "main:has(> header h1)" },
    { name: "settings content", selector: "main:has(> header h1) > main" },
    { name: "email settings", selector: "#settings-panel-notifications" },
  ];
  await expect(page.getByRole("heading", { name: "Settings", level: 1 })).toBeVisible();
  await expect(page.getByText("Email preview", { exact: true })).toBeVisible();
  await run.check("email tab", { allow, panes });
  // F-06: opening the preview shows the long test recipient; the page and its panes stay in bounds.
  await page.getByText("Email preview", { exact: true }).click();
  const send = page.getByRole("button", { name: "Send test email" });
  await expect(send).toBeVisible();
  // The long address must really be the one shown, or the case stops testing long data (compared in the page, never printed).
  const shown = await send.locator("xpath=..").evaluate((row, email) => row.textContent?.includes(email) ?? false, LONG.email);
  expect(shown, "the preview names the long test recipient").toBe(true);
  await run.check("email preview open", { allow, panes });
  // At 390 the spill stays inside the viewport: the card's sections, text and fields must stay inside its padding.
  const by = await page.getByRole("region", { name: "Notifications" }).evaluate((section) => {
    const card = section.parentElement!, cs = getComputedStyle(card);
    const inner = card.getBoundingClientRect().right - parseFloat(cs.paddingRight) - parseFloat(cs.borderRightWidth);
    const parts = Array.from(card.querySelectorAll("section, details, p, input, textarea"));
    return Math.round(Math.max(...parts.map((el) => el.getBoundingClientRect().right - inner)) * 10) / 10;
  });
  run.expectExact("email preview open", "card-content-inside", "email settings card", by <= 1, { by });
  await run.finish();
}));

// ─── Bordered groups around touch controls (L4b) ─────────────────────────────────────────────────

/**
 * Per control in `group`: its accessible name (app copy, used only as a key), how far it pokes past
 * the group's border, its height, and the height it needs on touch: 44px, less the group's own
 * border when it draws one round them. A fixed height around controls that grow to 44px on touch
 * lets them jut out, or cuts them off when the group hides overflow.
 */
const pokingOut = (group: Locator, controls: string) => group.evaluate((el, selector) => {
  const g = el.getBoundingClientRect(), cs = getComputedStyle(el);
  const top = g.top + parseFloat(cs.borderTopWidth), bottom = g.bottom - parseFloat(cs.borderBottomWidth);
  return Array.from(el.querySelectorAll(selector), (control) => {
    const r = control.getBoundingClientRect();
    return {
      name: control.getAttribute("aria-label") ?? control.textContent?.trim() ?? "",
      by: Math.round(Math.max(top - r.top, r.bottom - bottom, 0)),
      height: Math.round(r.height * 10) / 10,
      touchMin: 44 - (g.height - (bottom - top)),
    };
  });
}, controls);

/** Services view options by label (app copy). */
const SERVICES_VIEW: Record<string, string> = { List: "list", "Who does what": "matrix", Prices: "prices" };

layoutCase("staff-services", (vp, open) => test("staff services: the List | Who does what | Prices switch", async ({ page }, info) => {
  const run = await open(page, info, "/tests/browser/staff-roster.html?layout&tab=services");
  const group = page.locator('[aria-label="Services view"]');
  const options = group.locator("button");
  await expect(options).toHaveCount(3);
  const allow = [
    tabStrip("Staff bookings sections"),
    { check: "pane-scroll-x" as const, selector: ".overflow-x-auto:has(> table)", reason: "the staff × services table scrolls in its own box, its service column sticky" },
  ];
  for (const state of ["list", "who does what", "prices"] as const) {
    if (state === "who does what") {
      await options.nth(1).click();
      await expect(page.getByRole("checkbox", { name: / performs / }).first()).toBeVisible();
    }
    if (state === "prices") {
      await options.nth(2).click();
      await expect(page.getByRole("textbox", { name: /^New price for / }).first()).toBeVisible();
    }
    await run.check(state, { allow });
    // F-11: each option stays inside the switch's border, at 44px on touch.
    for (const option of await pokingOut(group, "button")) {
      const value = SERVICES_VIEW[option.name];
      if (!value) throw new Error("a Services view option has an unknown label");
      run.expectExact(state, "control-inside", `services view › ${value}`, option.by <= 1, { by: option.by });
      if (vp.hasTouch) run.expectExact(state, "touch-height", `services view › ${value}`, option.height >= option.touchMin, { height: option.height });
    }
  }
  await run.finish();
}));

/** How far `el`'s content is cut by its own box, and whether its last child (a badge) shows whole inside it. */
const clippedTitle = (el: Element) => {
  const box = el.getBoundingClientRect(), badge = el.lastElementChild?.getBoundingClientRect();
  return { cut: el.scrollWidth - el.clientWidth, badge: badge ? badge.left >= box.left - 1 && badge.right <= box.right + 1 && badge.width > 0 : false };
};
/** `el`'s width, and the content width of its nearest ancestor matching `row`. */
const widthInRow = (el: Element, row: string) => {
  const box = el.closest(row)!, cs = getComputedStyle(box);
  return { width: Math.round(el.getBoundingClientRect().width), row: Math.round(box.clientWidth - parseFloat(cs.paddingLeft) - parseFloat(cs.paddingRight)) };
};

layoutCase("property-editor", (_vp, open) => test("property editor: a long villa name, its 360 rooms and Pricing & OTA", async ({ page }, info) => {
  const editor = "/tests/browser/property-editor.html?layout&path=/admin/properties/fx";
  const run = await open(page, info, editor);
  const heading = page.getByRole("main").getByRole("heading", { level: 2 }).first();
  await expect(heading).toBeVisible();
  // F-04: with a long villa name, Details, 360 rooms and Pricing & OTA keep the page and panes in bounds.
  await run.check("details");
  // F-07: the name isn't cut and its status badge shows whole.
  const title = await heading.evaluate(clippedTitle);
  run.expectExact("details", "title-and-badge-visible", "villa header", title.cut <= 1 && title.badge, title);

  await page.goto(`${editor}&tab=tourScenes`);
  // A room is one row until it is opened.
  await page.getByRole("main").locator("button[aria-expanded]").filter({ hasText: /^1\. / }).click();
  const room = page.getByRole("main").locator("li").filter({ has: page.locator("form") }).first();
  await expect(room).toBeVisible();
  await run.check("360 rooms");
  // F-09: the opened room's form keeps 14rem (or its whole row), never a sliver.
  const form = await room.locator("form").first().evaluate(widthInRow, "div");
  run.expectExact("360 rooms", "form-min-width", "360 room › form", form.width >= Math.min(224, form.row) - 1, form);
  // F-09: Move earlier, Move later and Delete wrap together: one line.
  const icons = await room.getByRole("button", { name: /^(Move .+ (earlier|later) in the tour|Delete .+)$/ }).evaluateAll((els) => els.map((el) => Math.round(el.getBoundingClientRect().top)));
  expect(icons.length, "the room's reorder and delete buttons").toBe(3);
  run.expectExact("360 rooms", "group-one-line", "360 room › reorder and delete", new Set(icons).size === 1, { lines: new Set(icons).size });

  await page.goto(`${editor}&tab=pricing`);
  const description = page.getByText(/^Nightly prices on Booking\.com/);
  await expect(description).toBeVisible();
  await run.check("pricing");
  // F-10: the section's description keeps 12rem (or the whole header) beside its action link.
  const text = await description.evaluate(widthInRow, "header");
  run.expectExact("pricing", "description-min-width", "OTA rates header", text.width >= Math.min(192, text.row) - 1, text);
  await run.finish();
}));

layoutCase("room-detail", (_vp, open) => test("room detail: the breadcrumb with a long resort and villa name", async ({ page }, info) => {
  const run = await open(page, info, "/tests/browser/room-detail.html?layout&path=/rooms/fixture-villa");
  const crumbs = page.getByRole("navigation").first().getByRole("link");
  await expect(crumbs).toHaveCount(2);
  await run.check("top of page");
  // F-24: the resort and Our Villas links each keep one line; the crumbs wrap whole instead.
  for (const [index, name] of ["home", "villas"].entries()) {
    const [crumb] = await crumbs.nth(index).evaluateAll(measureText);
    run.expectExact("top of page", "crumb-one-line", `room breadcrumb › ${name}`, crumb!.lines === 1, { lines: crumb!.lines });
  }
  await run.finish();
}));

/** The chat contact field's controls by accessible name (app copy). */
const CONTACT_CONTROL: Record<string, string> = { "Preferred app": "app picker", "Contact handle": "handle" };

layoutCase("chat-composer", (vp, open) => test("chat composer: the contact app and handle field", async ({ page }, info) => {
  const run = await open(page, info, "/tests/browser/chat-composer.html?layout");
  await page.getByTestId("chat-footer").locator("summary").click();
  const field = page.getByTestId("contact-app-field");
  await expect(field).toBeVisible();
  await run.check("contact details open");
  // N-1: the app picker and the handle stay whole inside the field, at 44px on touch.
  const controls = await pokingOut(field, "button, input");
  expect(controls.length, "the field holds the app picker and the handle").toBe(2);
  for (const control of controls) {
    const key = CONTACT_CONTROL[control.name];
    if (!key) throw new Error("a contact field control has an unknown name");
    run.expectExact("contact details open", "control-inside", `contact field › ${key}`, control.by <= 1, { by: control.by });
    // The InputGroup field is 44px on touch and each control fills it inside the border. (This guards
    // the field's own height; the ToggleGroup's touch height is checked by staff-services and receipt-refund.)
    if (vp.hasTouch) run.expectExact("contact details open", "touch-height", `contact field › ${key}`, control.height >= control.touchMin, { height: control.height });
  }
  await run.finish();
}));

/**
 * A short-link field: whether the box that cuts its address prefix shows an ellipsis (a flex or grid
 * box never does), the field's height, and the input's share of its width.
 */
const shortLinkField = (input: Locator) => input.evaluate((el) => {
  const field = el.parentElement!;
  const text = document.createTreeWalker(field.firstElementChild!, NodeFilter.SHOW_TEXT).nextNode();
  let clip: Element | null = null;
  for (let node = text?.parentElement ?? null; node && node !== field; node = node.parentElement) {
    if (getComputedStyle(node).overflowX !== "visible") { clip = node; break; }
  }
  const cut = !!clip && clip.scrollWidth > clip.clientWidth + 1;
  const cs = clip ? getComputedStyle(clip) : null;
  const f = field.getBoundingClientRect();
  return {
    cut,
    ellipsis: !cut || (cs!.textOverflow === "ellipsis" && !/flex|grid/.test(cs!.display)),
    height: Math.round(f.height),
    share: Math.round((el.getBoundingClientRect().width / f.width) * 100) / 100,
  };
});

layoutCase("short-link", (vp, open) => test("short link: a long site address before the slug", async ({ page }, info) => {
  const run = await open(page, info, "/tests/browser/marketing-short-link.html?layout");
  const states = [
    { state: "link editor", locator: "link editor short link", input: page.getByRole("textbox", { name: "Short link" }) },
    { state: "qr card setup", locator: "qr card short link", input: page.getByRole("dialog").getByRole("textbox", { name: "Short link" }) },
  ];
  for (const { state, locator, input } of states) {
    if (state === "qr card setup") await page.getByRole("button", { name: "Open the QR card" }).click();
    // The link form keeps its slug field under More.
    else await page.getByRole("button", { name: /^More/ }).click();
    await expect(input).toBeVisible();
    await run.check(state);
    // F-12: the long address ends in an ellipsis inside its own span, the field is 44px tall on
    // touch (40px with a mouse), and the slug keeps a usable width.
    const field = await shortLinkField(input);
    if (state === "link editor") expect(field.cut, "the long site address is cut in the link editor").toBe(true);
    run.expectExact(state, "prefix-ellipsis", `${locator} › prefix`, field.ellipsis, { cut: field.cut });
    run.expectExact(state, "field-height", `${locator} › field`, field.height >= (vp.hasTouch ? 44 : 40), { height: field.height });
    run.expectExact(state, "input-width", `${locator} › slug`, field.share >= 0.4, { share: field.share });
  }
  await run.finish();
}));

layoutCase("record-payment", (_vp, open) => test("record payment: the Paid by options", async ({ page }, info) => {
  await page.clock.setFixedTime(DESK_NOW);
  const prefs = encodeURIComponent(JSON.stringify({ hotel: { calendar: "hotel", view: "month", updatedAt: 1 } }));
  const run = await open(page, info, `/tests/browser/booking-desk.html?layout&prefs=${prefs}`);
  await page.locator("[data-slot=event-calendar-event]", { hasText: "Maya Lin" }).first().click();
  await page.getByRole("dialog", { name: "Booking for Maya Lin" }).getByRole("button", { name: "More stay actions" }).click();
  await page.getByRole("menuitem", { name: "Record payment…" }).click();
  const dialog = page.getByRole("dialog", { name: "Record a payment taken elsewhere" });
  const methods = dialog.getByRole("radiogroup", { name: "Paid by" }).getByRole("radio");
  await expect(methods.first()).toBeVisible();
  await run.check("record payment open");
  // MethodPicker sizes its options to 44px with a mouse too: the segmented minimum must not override it.
  // Each option is keyed by its label (app copy), as a slug.
  const sized = await methods.evaluateAll((els) => els.map((el) => ({
    key: (el.textContent ?? "").trim().toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, ""),
    height: Math.round(el.getBoundingClientRect().height * 10) / 10,
  })));
  expect(sized.length, "the picker lists the desk's payment methods").toBeGreaterThan(1);
  for (const method of sized) {
    if (!/^[a-z0-9-]{1,24}$/.test(method.key)) throw new Error("a Paid by option has an unexpected label");
    run.expectExact("record payment open", "option-height", `paid by › ${method.key}`, method.height >= 44, { height: method.height });
  }
  await run.finish();
}));

/** The report's date buttons by label (app copy). */
const DATE_BUTTON: Record<string, string> = { "Apply dates": "apply", "Last month": "last month", "Month to date": "month to date" };

layoutCase("profit-filters", (_vp, open) => test("profitability: the report's date filters and presets", async ({ page }, info) => {
  const run = await open(page, info, "/tests/browser/profitability.html?layout");
  const filters = page.getByRole("region", { name: "Report filters" });
  const buttons = filters.getByRole("button", { name: /^(Apply dates|Last month|Month to date)$/ });
  await expect(buttons).toHaveCount(3);
  await run.check("filters");
  // F-27: Apply dates and each preset keep their label on one line.
  for (const button of await buttons.evaluateAll(measureText)) {
    const name = DATE_BUTTON[button.label];
    if (!name) throw new Error("a date button has an unknown label");
    run.expectExact("filters", "button-label-one-line", `report dates › ${name}`, button.lines === 1, { lines: button.lines });
  }
  await run.finish();
}));

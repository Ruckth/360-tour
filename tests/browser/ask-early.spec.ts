import { expect, test, type Page } from "@playwright/test";

/*
 * What a page of the admin is asked before it opens (admin/early): as a finger goes down on its link or a mouse rests on
 * it, and on a phone the pages of the tab bar, once, when nothing else goes on. The page must then ask for the very same,
 * or each is read twice; nobody asks for what they may not see; and asking leaves no trace.
 */
type Fixture = {
  fixtureReads: { name: string; args: Record<string, unknown>; answered?: number }[]; startReads: () => void; fixtureOpen: () => string[];
  fixtureRouter: { push: (href: string) => void }; visitFixture?: { refused: string[]; customers: Record<string, string>; as: (person: string, href?: string) => void }; stockFixture?: { refused: string[] };
};
type Asked = { name: string; args: string };
const asked = (page: Page): Promise<Asked[]> => page.evaluate(() => (window as unknown as Fixture).fixtureReads.map(({ name, args }) => ({ name, args: JSON.stringify(args) })));
const names = async (page: Page) => (await asked(page)).map((read) => read.name);
const startReads = (page: Page) => page.evaluate(() => (window as unknown as Fixture).startReads());
const refused = (page: Page) => page.evaluate(() => { const { visitFixture, stockFixture } = window as unknown as Fixture; return (visitFixture ?? stockFixture)!.refused; });
const openNow = (page: Page) => page.evaluate(() => (window as unknown as Fixture).fixtureOpen());
/** Every answer is there, and no other question has come for a moment. */
const settled = (page: Page) => expect.poll(() => page.evaluate(async () => {
  const app = window as unknown as Fixture, count = app.fixtureReads.length, quiet = () => app.fixtureReads.every((read) => read.answered !== undefined);
  if (!quiet()) return false;
  await new Promise((resolve) => setTimeout(resolve, 400));
  return quiet() && app.fixtureReads.length === count;
}), { timeout: 30_000 }).toBe(true);
/** A finger on a link to that page, not let go: the link is put there, as the phone keeps some in its menu. */
async function press(page: Page, href: string) {
  await page.evaluate((to) => {
    document.querySelector("a[data-pressed]")?.remove();
    const link = Object.assign(document.createElement("a"), { href: to, textContent: "page" });
    link.dataset.pressed = "";
    document.body.append(link);
    link.dispatchEvent(new TouchEvent("touchstart", { bubbles: true }));
    link.dispatchEvent(new PointerEvent("pointerdown", { bubbles: true, button: 0, pointerType: "touch" }));
  }, href);
}
const open = async (page: Page, fixture: string, as: string, path: string) => {
  await page.goto(`/tests/browser/${fixture}as=${as}&net=60&path=${encodeURIComponent(path)}`);
  await page.waitForFunction(() => (window as unknown as Fixture).fixtureReads?.length > 0, undefined, { timeout: 60_000 });
  await settled(page);
  // The questions of each page are code of their own, fetched when the browser is idle.
  await page.waitForTimeout(300);
};
const VISIT = "customer-visit.html?switches=off&", STOCK = "stock.html?";

/** Pages this person's menu has, and one question each must have asked before it opened; null: nothing is asked ahead for them. */
const PAGES: { fixture: string; as: string; from: string; pages: Record<string, string | null> }[] = [
  { fixture: VISIT, as: "owner", from: "/admin/marketing/dashboard", pages: {
    "/admin/today": "bookings/admin:listForAdmin", "/admin/chats": "messaging/adminChat:listSessions", "/admin/hotel": "bookings/admin:listForAdmin",
    "/admin/staff/calendar": "services/admin:listSchedule", "/admin/checkout": "pos/catalog:stableCatalog", "/admin/customers": "pos/customers:listCustomers", "/admin/customers/nicha": "pos/customers:getCustomer" } },
  { fixture: VISIT, as: "manager", from: "/admin/chats", pages: {
    "/admin/today": "bookings/admin:listForAdmin", "/admin/hotel": "bookings/admin:listForAdmin", "/admin/staff/calendar": "services/admin:listSchedule", "/admin/customers": null, "/admin/checkout": "pos/catalog:stableCatalog" } },
  // Links nobody of the till has in their menu, as somebody might paste one.
  { fixture: VISIT, as: "cashier", from: "/admin/checkout", pages: { "/admin/today": null, "/admin/chats": null, "/admin/hotel": null, "/admin/marketing/dashboard": null } },
  ...["owner", "lead", "buyer", "receiver", "requester", "none"].map((as) => ({ fixture: STOCK, as, from: "/admin/today", pages: {
    "/admin/stock/balances": as === "none" ? "commerce/stock:access" : "commerce/stock:listBalances", "/admin/stock/expansion": as === "none" ? "commerce/stock:access" : "commerce/stockExpansion:listTransfers",
    "/admin/stock/purchasing": "commerce/stock:access", "/admin/stock/valuation": as === "owner" ? "commerce/stockValuation:totalsPage" : "commerce/stockValuation:overview" } })),
];

test.describe("a finger on a link", () => {
  test.use({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true });
  // Only what the finger asks: a phone that saves data asks nothing by itself when it is idle (its own tests are below).
  test.beforeEach(({ page }) => page.addInitScript(() => Object.defineProperty(navigator, "connection", { value: { saveData: true } })));
  for (const { fixture, as, from, pages } of PAGES) {
    test(`${fixture.startsWith("stock") ? "stock " : ""}${as}: asks what the page asks, once, and nothing they may not see`, async ({ page }) => {
      test.setTimeout(150_000);
      for (const [to, must] of Object.entries(pages)) {
        await open(page, fixture, as, from);
        const href = await page.evaluate((path) => path.replace(/customers\/(\w+)/, (all, name: string) => `customers/${(window as unknown as Fixture).visitFixture?.customers[name] ?? name}`), to);
        await startReads(page);
        await press(page, href);
        await settled(page);
        const early = await asked(page);
        if (must) expect(early.map((read) => read.name), `${to} asks early`).toContain(must);
        expect(early.filter((read) => read.name.startsWith("write ")), `${to} writes nothing`).toEqual([]);
        await startReads(page);
        await page.evaluate((path) => (window as unknown as Fixture).fixtureRouter.push(path), href);
        await settled(page);
        const page2 = await asked(page), again = page2.filter((read) => early.some((before) => before.name === read.name && before.args === read.args));
        expect(again, `${to} asks nothing twice`).toEqual([]);
        // The same question with other arguments: one of the two was for nothing. Only Purchasing asks for its open orders before
        // it knows whether somebody has other work waiting there, such as a delivery due (askPurchasingLists).
        const guess = (read: Asked) => read.name === "commerce/purchasing:orders" && read.args.includes('"phase":"open"');
        const others = early.filter((read) => !guess(read) && page2.some((later) => later.name === read.name)).map((read) => `${read.name} ${read.args} / ${page2.find((later) => later.name === read.name)!.args}`);
        expect(others, `${to} asks what was asked`).toEqual([]);
        expect(await refused(page), to).toEqual([]);
      }
    });
  }
});

test("a calendar left on another day is asked for that day, once", async ({ page }) => {
  // Four whole pages of the admin, one after the other.
  test.setTimeout(120_000);
  await page.setViewportSize({ width: 1280, height: 800 });
  // Ten weeks on, by the resort's day; a tab keeps it until the day is over.
  const later = new Date(Date.now() + 7 * 3_600_000 + 70 * 86_400_000).toISOString().slice(0, 10);
  for (const [path, question] of [["/admin/hotel", "bookings/admin:listForAdmin"], ["/admin/staff/calendar", "services/admin:listSchedule"]] as const) {
    await open(page, VISIT, "owner", `${path}?date=${later}`);
    await open(page, VISIT, "owner", "/admin/marketing/dashboard");
    const days = async () => (await asked(page)).filter((read) => read.name === question).map((read) => read.args);
    await startReads(page);
    await press(page, path);
    await settled(page);
    const early = await days();
    expect(early.length, `${path} asks early`).toBeGreaterThan(0);
    await startReads(page);
    await page.evaluate((to) => (window as unknown as Fixture).fixtureRouter.push(to), path);
    await settled(page);
    expect(await days(), `${path} asks for no other days`).toEqual([]);
  }
});

test("a mouse passing over a link asks nothing; one that rests there does, and so does the keyboard", async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 800 });
  await open(page, VISIT, "owner", "/admin/today");
  const chats = page.locator("a[href='/admin/chats']:visible").first();
  await startReads(page);
  await chats.hover();
  await page.mouse.move(900, 700);
  await page.waitForTimeout(400);
  expect(await names(page)).toEqual([]);
  await chats.hover();
  await expect.poll(() => names(page)).toContain("messaging/adminChat:listSessions");
  // Nobody came: ten seconds later it lets go.
  await expect.poll(() => openNow(page), { timeout: 15_000 }).not.toContain("messaging/adminChat:listSessions");
  await page.mouse.move(900, 700);
  await startReads(page);
  await page.locator("a[href='/admin/customers']:visible").first().press("Shift");
  await expect.poll(() => names(page)).toContain("pos/customers:listCustomers");
  expect(await refused(page)).toEqual([]);
});

test.describe("a phone that is idle", () => {
  test.use({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true });
  const CHATS = "messaging/adminChat:listSessions", CATALOG = "pos/catalog:stableCatalog";

  test("asks for the pages of the tab bar once, and writes nothing", async ({ page }) => {
    await open(page, VISIT, "owner", "/admin/today");
    await expect.poll(() => names(page), { timeout: 15_000 }).toEqual(expect.arrayContaining([CHATS, CATALOG]));
    await settled(page);
    const all = await asked(page);
    expect(all.filter((read) => read.name.startsWith("write "))).toEqual([]);
    expect(all.filter((read, index) => all.findIndex((one) => one.name === read.name && one.args === read.args) !== index)).toEqual([]);
    // Another page and back: not a second time.
    await startReads(page);
    await page.evaluate(() => (window as unknown as Fixture).fixtureRouter.push("/admin/chats"));
    await settled(page);
    await page.waitForTimeout(5_000);
    expect(await names(page)).not.toContain(CATALOG);
    expect(await refused(page)).toEqual([]);
  });

  test("does not ask for them again after a while at the till, though the account was read again", async ({ page }) => {
    await page.clock.install();
    await page.goto(`/tests/browser/${VISIT}as=owner&net=20&path=/admin/today`);
    await page.waitForFunction(() => (window as unknown as Fixture).fixtureReads?.length > 0, undefined, { timeout: 60_000 });
    // Answers come over a real line, so the clock waits for them a little.
    const pass = async (seconds: number) => { for (let at = 0; at < seconds; at++) { await page.clock.runFor(1_000); await page.waitForTimeout(20); } };
    await pass(12);
    expect(await names(page)).toEqual(expect.arrayContaining([CHATS, CATALOG]));
    await page.evaluate(() => (window as unknown as Fixture).fixtureRouter.push("/admin/checkout"));
    // Nothing of the first time is held any more.
    await pass(130);
    expect(await openNow(page)).not.toContain(CHATS);
    await startReads(page);
    await page.evaluate(() => (window as unknown as Fixture).fixtureRouter.push("/admin/today"));
    await pass(12);
    expect(await names(page)).not.toContain(CHATS);
  });

  for (const [what, connection] of [["a phone that saves data", { saveData: true }], ["a slow line", { effectiveType: "2g" }]] as const) {
    test(`${what} asks for nothing nobody asked for`, async ({ page }) => {
      await page.addInitScript((value) => Object.defineProperty(navigator, "connection", { value }), connection);
      await open(page, VISIT, "owner", "/admin/today");
      await page.waitForTimeout(6_000);
      expect(await names(page)).not.toContain(CHATS);
      expect(await names(page)).not.toContain(CATALOG);
    });
  }

  test("nothing runs beside the till", async ({ page }) => {
    await open(page, VISIT, "owner", "/admin/checkout");
    await page.waitForTimeout(6_000);
    expect(await names(page)).not.toContain(CHATS);
    expect(await names(page)).not.toContain("bookings/admin:listForAdmin");
  });
});

test("nothing kept or asked ahead for one person is there for the next", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await open(page, VISIT, "owner", "/admin/customers");
  for (const next of ["/admin/today", "/admin/chats", "/admin/checkout"]) {
    await page.evaluate((path) => (window as unknown as Fixture).fixtureRouter.push(path), next);
    await settled(page);
  }
  expect(await openNow(page)).toEqual(expect.arrayContaining(["pos/customers:listCustomers", "bookings/admin:listForAdmin", "messaging/adminChat:listSessions"]));
  await page.evaluate(() => (window as unknown as Fixture).visitFixture!.as("cashier", "/admin/checkout"));
  await settled(page);
  for (const theirs of ["pos/customers:listCustomers", "bookings/admin:listForAdmin", "messaging/adminChat:listSessions"]) expect(await openNow(page)).not.toContain(theirs);
  expect(await refused(page)).toEqual([]);
});

test("sums every sale changes are not kept after their page closes; the rest of the page is", async ({ page }) => {
  await open(page, STOCK, "owner", "/admin/stock/valuation");
  const sums = ["commerce/stockValuation:totalsPage", "commerce/stockMargins:margins", "commerce/stockMargins:losses"];
  expect(await openNow(page)).toEqual(expect.arrayContaining(sums));
  await page.evaluate(() => (window as unknown as Fixture).fixtureRouter.push("/admin/stock/purchasing"));
  await settled(page);
  // The page asked for one of them early, which holds it for ten seconds.
  await expect.poll(async () => (await openNow(page)).filter((name) => sums.includes(name)), { timeout: 15_000 }).toEqual([]);
  expect(await openNow(page)).toEqual(expect.arrayContaining(["commerce/stockValuation:overview", "commerce/stockValuation:listItems"]));
});

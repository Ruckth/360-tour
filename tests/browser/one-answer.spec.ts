import { expect, test, type Page } from "@playwright/test";

/*
 * How many answers in a row a screen waits for before it is whole (tests/browser/slow-line.ts, `wave`), opened by its
 * address or with a tap. The first answer of a page opened by its address is always the account: what may be shown.
 */
type Fixture = {
  fixtureReads: { name: string; wave: number; answered?: number }[]; startReads: () => void;
  visitFixture: { refused: string[]; customers: Record<string, string> };
};
const reads = (page: Page) => page.evaluate(() => (window as unknown as Fixture).fixtureReads.map(({ name, wave }) => ({ name, wave })));
const startReads = (page: Page) => page.evaluate(() => (window as unknown as Fixture).startReads());
const refused = (page: Page) => page.evaluate(() => (window as unknown as Fixture).visitFixture.refused);
const settled = (page: Page) => expect.poll(() => page.evaluate(async () => {
  const app = window as unknown as Fixture, count = app.fixtureReads.length, quiet = () => app.fixtureReads.every((read) => read.answered !== undefined);
  if (!count || !quiet()) return false;
  await new Promise((resolve) => setTimeout(resolve, 400));
  return quiet() && app.fixtureReads.length === count;
}), { timeout: 30_000 }).toBe(true);
const open = async (page: Page, path: string, { as = "owner", switches = "off" } = {}) => {
  await page.goto(`/tests/browser/customer-visit.html?switches=${switches}&as=${as}&net=100&path=${encodeURIComponent(path)}`);
  await page.waitForFunction(() => (window as unknown as Fixture).fixtureReads?.length > 0, undefined, { timeout: 60_000 });
  await settled(page);
};
/** The questions that waited for more answers than `most`: none may. */
const later = async (page: Page, most: number) => (await reads(page)).filter((read) => read.wave > most).map((read) => `${read.wave} ${read.name}`);

const PROFILE = ["pos/customers:getCustomer", "pos/customerValue:customerValue", "pos/customerHistory:customerUnpaid", "pos/customerHistory:customerTransactions", "pos/customerTags:customerTags"];

test("a customer's page asks everything once the account is known", async ({ page }) => {
  await open(page, "/admin/customers/nicha");
  await expect(page.getByRole("heading", { name: /Nicha/ }).first()).toBeVisible();
  const all = await reads(page);
  for (const name of PROFILE) expect(all.filter((read) => read.name === name), `${name} is asked once, with the rest`).toEqual([{ name, wave: 2 }]);
  expect(await later(page, 2)).toEqual([]);
  expect(await refused(page)).toEqual([]);
});

test("a customer's quick view asks everything with the tap", async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 900 });
  await open(page, "/admin/customers");
  await startReads(page);
  await page.locator("[data-quick-view]").first().click();
  await settled(page);
  const all = await reads(page);
  for (const name of PROFILE) expect(all.filter((read) => read.name === name), `${name} is asked once, with the rest`).toEqual([{ name, wave: 1 }]);
  expect(await later(page, 1)).toEqual([]);
  expect(await refused(page)).toEqual([]);
});

for (const switches of ["off", "on"]) {
  test(`Today comes with its links and tiers, the visit page ${switches}`, async ({ page }) => {
    await open(page, "/admin/today", { switches });
    const arrivals = page.getByRole("list").filter({ has: page.getByRole("link", { name: switches === "on" ? /^Open visit: / : /^View customer: / }) });
    await expect(arrivals.first()).toBeVisible();
    const all = await reads(page);
    expect(all.filter((read) => read.name === "bookings/guestLinks:arrivalCustomers")).toEqual([{ name: "bookings/guestLinks:arrivalCustomers", wave: 2 }]);
    // Who needs cover is asked once the page is there, so the page never waits for it.
    expect(await later(page, 2)).toEqual(["3 services/cover:needsCover"]);
    expect(await refused(page)).toEqual([]);
  });
}

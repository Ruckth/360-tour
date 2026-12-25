import { expect, test, type Page } from "@playwright/test";

/*
 * What is asked for ahead of the page: as a customer of today is pressed, for the one who is likely next
 * (customer-visit/load/ask-ahead.ts), and as a tab is pressed (load/ask-tabs.ts). The page must then ask for the very
 * same, or each is read twice; and nobody asks for what they may not see.
 */
type Ahead = { fixtureReads: { name: string; args: Record<string, unknown>; answered?: number; wave: number }[]; startReads: () => void; visitFixture: { refused: string[]; customers: Record<string, string> } };
const reads = (page: Page) => page.evaluate(() => (window as unknown as Ahead).fixtureReads.map(({ name, args, wave }) => ({ name, args: JSON.stringify(args), wave })));
const settled = (page: Page) => expect.poll(() => page.evaluate(async () => {
  const quiet = () => (window as unknown as Ahead).fixtureReads.every((read) => read.answered !== undefined) && !document.querySelector("[data-loading]");
  const count = (window as unknown as Ahead).fixtureReads.length;
  if (!count || !quiet()) return false;
  await new Promise((resolve) => setTimeout(resolve, 400));
  return quiet() && (window as unknown as Ahead).fixtureReads.length === count;
}), { timeout: 30_000 }).toBe(true);
const address = (as: string, path: string) => `/tests/browser/customer-visit.html?switches=all&net=150&as=${as}&path=${encodeURIComponent(path)}`;

/** Asked as the row is pressed. Each only by who may ask it, and care or stay by the kind of visit. */
const AHEAD = ["visits/visit:open", "visits/care:current", "visits/stay:details", "visits/warnings:list", "visits/health:status", "visits/care:history", "visits/visit:pastForms", "visits/visit:pastBookings"];
/** Goes on record as opened, so never before the page shows it. */
const ON_RECORD = ["visits/files:list", "visits/health:results"];
/** Asked anew for each page, on purpose. Nothing on it waits for the answer. */
const EACH_TIME = ["visits/access:until", "visits/pageLink:erased", "visits/day:next"];
const OF_DETAILS = ["bookings/guestLinks:customerStays", "pos/guestProfileOptions:forCustomer"];
const onRecord = (name: string) => ON_RECORD.includes(name) || name.endsWith(":open") && name !== "visits/visit:open";
/** Names asked with more than one set of arguments, or more than once. */
const twice = (asked: { name: string; args: string }[]) => asked.filter(({ name }, index) => asked.findIndex((read) => read.name === name) !== index).map(({ name, args }) => `${name} ${args}`);
const startReads = (page: Page) => page.evaluate(() => (window as unknown as Ahead).startReads());
const refused = (page: Page) => page.evaluate(() => (window as unknown as Ahead).visitFixture.refused);
const beside = (page: Page) => page.getByLabel("Today’s visits").first();

for (const as of ["owner", "nurse", "doctor", "therapist", "frontdesk"]) {
  test(`${as}: what a tap asks for is what the page asks for, once`, async ({ page }) => {
    test.setTimeout(120_000);
    const rows = page.getByRole("main").locator("a[href*='visit=']");
    const list = async () => {
      await page.goto(address(as, "/admin/customers?scope=today"));
      await expect(rows.first()).toBeVisible({ timeout: 40_000 });
      await settled(page);
    };
    await list();
    const links = [...new Set(await rows.evaluateAll((all) => all.map((link) => link.getAttribute("href")!)))];
    expect(links.length).toBeGreaterThan(2);
    // One treatment and one stay at least, when the person has both.
    for (const href of [links.find((link) => link.includes("visit=a_")), links.find((link) => link.includes("visit=b_"))]) {
      if (!href) continue;
      await list();
      // The one who is likely next has been asked for already, with the list.
      const [, customer, visit] = /customers\/([^/?]+)\?.*visit=([^&]+)/.exec(href)!;
      const about = ({ args }: { args: string }) => {
        const asks = JSON.parse(args) as { customerId?: string; visit?: string; before?: string };
        return asks.visit ?? asks.before ? (asks.visit ?? asks.before) === visit : asks.customerId === customer;
      };
      const already = (await reads(page)).filter(about);
      expect(already.filter((read) => onRecord(read.name))).toEqual([]);
      await startReads(page);
      await rows.and(page.locator(`a[href="${href}"]`)).first().click();
      await expect(page.getByRole("heading", { level: 1 }).first()).toBeVisible();
      await settled(page);
      const asked = (await reads(page)).filter(about);
      // WhileOpen asks each time it is drawn from the start, which the fixture counts and the real client doesn't.
      expect(twice([...already, ...asked].filter((read) => !onRecord(read.name) && read.name !== "visits/access:until")), href).toEqual([]);
      expect(asked.filter((read) => AHEAD.includes(read.name) && read.wave > 1).map((read) => read.name), "waits for another answer").toEqual([]);
      expect([...already, ...asked].filter((read) => read.name === "visits/visit:open")).toHaveLength(1);
      expect(await refused(page)).toEqual([]);
    }
  });
}

test("nothing that goes on record as opened is asked for by the press alone", async ({ page }) => {
  await page.goto(address("owner", "/admin/customers?scope=today"));
  const row = page.getByRole("main").getByRole("link", { name: /Nicha/ }).first();
  await expect(row).toBeVisible({ timeout: 40_000 });
  await settled(page);
  const already = await reads(page);
  await startReads(page);
  // Pressed, and moved away before letting go: no page opens.
  await row.hover();
  await page.mouse.down();
  await page.mouse.move(2, 2);
  await page.mouse.up();
  await page.waitForTimeout(600);
  const asked = [...already, ...await reads(page)].map((read) => read.name);
  expect(asked).toContain("visits/visit:open");
  expect(asked.filter(onRecord)).toEqual([]);
  await expect(page).toHaveURL(/scope(=|%3D)today/);
});

test("nurse: the form that is the next customer's step is there already", async ({ page }) => {
  await page.goto(address("nurse", "/admin/customers?scope=today"));
  const row = page.getByRole("main").getByRole("link", { name: /Somchai/ }).first();
  await expect(row).toBeVisible({ timeout: 40_000 });
  const visit = /visit=([^&]+)/.exec((await row.getAttribute("href"))!)![1]!;
  await settled(page);
  await startReads(page);
  await row.click();
  await expect(page.getByRole("heading", { level: 2, name: "Questions" })).toBeVisible();
  await settled(page);
  const { somchai } = await page.evaluate(() => (window as unknown as Ahead).visitFixture.customers);
  const about = (await reads(page)).filter((read) => read.args.includes(somchai!) || read.args.includes(visit));
  expect(about).not.toEqual([]);
  const asked = about.filter((read) => !onRecord(read.name) && !EACH_TIME.includes(read.name)).map((read) => read.name);
  // The answers from last time come after the form: reading them may go on record.
  for (const name of ["visits/visit:open", "visits/health:status", "visits/answers:prepare", "visits/health:standing"]) expect(asked).not.toContain(name);
  expect(await refused(page)).toEqual([]);
});

test("changing the tab asks for that tab alone, and again for nobody kept ready beside it", async ({ page }) => {
  test.setTimeout(90_000);
  await page.goto(address("owner", "/admin/customers?scope=today"));
  await page.getByRole("main").getByRole("link", { name: /Nicha/ }).first().click({ timeout: 40_000 });
  await expect(page.getByRole("heading", { level: 1, name: /Nicha/ })).toBeVisible();
  await settled(page);
  const { nicha } = await page.evaluate(() => (window as unknown as Ahead).visitFixture.customers);
  const tabs = page.getByRole("navigation", { name: "Customer page" });
  // Opening Files is a write, after which all answers come anew, with this person's own switches among them.
  for (const name of [/Files/, /Visit/]) {
    await startReads(page);
    await tabs.getByRole("link", { name }).click();
    await expect(tabs.getByRole("link", { name })).toHaveAttribute("aria-current", "page");
    await settled(page);
    expect((await reads(page)).filter((read) => !read.args.includes(nicha!)), `${name}`).toEqual([]);
  }
});

for (const as of ["owner", "therapist"]) {
  test(`${as}: the next customer is there already, but for what goes on record`, async ({ page }) => {
    test.setTimeout(120_000);
    await page.goto(address(as, "/admin/customers?scope=today"));
    await page.getByRole("main").getByRole("link", { name: /Nicha/ }).first().click({ timeout: 40_000 });
    await expect(page.getByRole("heading", { level: 1, name: /Nicha/ })).toBeVisible();
    await settled(page);
    const { nicha, somchai, anna } = await page.evaluate(() => (window as unknown as Ahead).visitFixture.customers);
    /** Opens another one's treatment beside this one: what was asked about them from the tap on. */
    const open = async (name: RegExp, id: string | undefined) => {
      expect(id).toBeTruthy();
      const link = beside(page).locator("a[href*='visit=a_']").and(page.getByRole("link", { name })).first();
      const visit = /visit=([^&]+)/.exec((await link.getAttribute("href"))!)![1]!;
      await startReads(page);
      await link.click();
      await expect(page.getByRole("heading", { level: 1, name })).toBeVisible();
      await settled(page);
      const about = (await reads(page)).filter((read) => read.args.includes(id!) || read.args.includes(visit));
      // What goes on record is asked by the page itself, so the tests of it here look at the right person.
      expect(about.filter((read) => onRecord(read.name)), `${name}`).not.toEqual([]);
      return about.filter((read) => !onRecord(read.name) && !EACH_TIME.includes(read.name));
    };
    // Somchai is in the house, but not the next of the day: the visit is there, and all of the rest is asked by the tap.
    const here = await open(/Somchai/, somchai);
    expect(here.map((read) => read.name)).not.toContain("visits/visit:open");
    expect(here.filter((read) => AHEAD.includes(read.name) && read.wave > 1)).toEqual([]);
    // The one just left, for who comes back at once; then the next of the day.
    expect(await open(/Nicha/, nicha)).toEqual([]);
    expect(await open(/Anna/, anna)).toEqual([]);
    expect(await refused(page)).toEqual([]);
  });

  test(`${as}: a tab asks for all of it as it is pressed, once`, async ({ page }) => {
    test.setTimeout(90_000);
    await page.goto(address(as, "/admin/customers/nicha"));
    const tabs = page.getByRole("navigation", { name: "Customer page" });
    await expect(tabs).toBeVisible({ timeout: 40_000 });
    await settled(page);
    for (const tab of ["Money", "Profile"]) {
      const link = tabs.getByRole("link", { name: tab });
      if (!await link.count()) continue;
      await startReads(page);
      await link.click();
      await expect(link).toHaveAttribute("aria-current", "page");
      await settled(page);
      // The profile has two lists of stays, one of them of earlier ones. Its Details, which come first for who may not
      // see the contact, ask once the profile is there.
      const asked = (await reads(page)).filter((read) => !read.args.includes('"range":"earlier"'));
      expect(asked.length, tab).toBeGreaterThan(0);
      expect(twice(asked), tab).toEqual([]);
      expect(asked.filter((read) => read.wave > 1 && !OF_DETAILS.includes(read.name)).map((read) => read.name), `${tab} waits for another answer`).toEqual([]);
    }
    expect(await refused(page)).toEqual([]);
  });
}

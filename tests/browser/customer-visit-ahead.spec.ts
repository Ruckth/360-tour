import { expect, test, type Page } from "@playwright/test";

/*
 * What a tap on a customer of today asks for ahead of the page (customer-visit/load/ask-ahead.ts): the page must then
 * ask for the very same, or each is read twice; and nobody asks for what they may not see.
 */
type Ahead = { fixtureReads: { name: string; args: Record<string, unknown>; answered?: number; wave: number }[]; startReads: () => void; visitFixture: { refused: string[] } };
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

for (const as of ["owner", "nurse", "doctor", "therapist", "frontdesk"]) {
  test(`${as}: what a tap asks for is what the page asks for, once`, async ({ page }) => {
    test.setTimeout(120_000);
    await page.goto(address(as, "/admin/customers?scope=today"));
    const rows = page.getByRole("main").locator("a[href*='visit=']");
    await expect(rows.first()).toBeVisible({ timeout: 40_000 });
    await settled(page);
    const links = [...new Set(await rows.evaluateAll((all) => all.map((link) => link.getAttribute("href")!)))];
    expect(links.length).toBeGreaterThan(2);
    // One treatment and one stay at least, when the person has both.
    for (const href of [links.find((link) => link.includes("visit=a_")), links.find((link) => link.includes("visit=b_"))]) {
      if (!href) continue;
      await page.evaluate(() => (window as unknown as Ahead).startReads());
      await rows.and(page.locator(`a[href="${href}"]`)).first().click();
      await expect(page.getByRole("heading", { level: 1 }).first()).toBeVisible();
      await settled(page);
      const asked = await reads(page);
      for (const name of AHEAD) {
        const own = asked.filter((read) => read.name === name);
        expect(own.length, `${name} for ${href}: ${own.map((read) => read.args).join(" and ")}`).toBeLessThanOrEqual(1);
        if (own[0]) expect(own[0].wave, `${name} waits for another answer`).toBe(1);
      }
      expect(asked.filter((read) => read.name === "visits/visit:open")).toHaveLength(1);
      expect(await page.evaluate(() => (window as unknown as Ahead).visitFixture.refused)).toEqual([]);
      await page.goBack();
      await expect(rows.first()).toBeVisible();
      await settled(page);
    }
  });
}

test("nothing that goes on record as opened is asked for by the press alone", async ({ page }) => {
  await page.goto(address("owner", "/admin/customers?scope=today"));
  const row = page.getByRole("main").getByRole("link", { name: /Nicha/ }).first();
  await expect(row).toBeVisible({ timeout: 40_000 });
  await settled(page);
  await page.evaluate(() => (window as unknown as Ahead).startReads());
  // Pressed, and moved away before letting go: no page opens.
  await row.hover();
  await page.mouse.down();
  await page.mouse.move(2, 2);
  await page.mouse.up();
  await page.waitForTimeout(600);
  const asked = (await reads(page)).map((read) => read.name);
  expect(asked).toContain("visits/visit:open");
  expect(asked.filter((name) => ON_RECORD.includes(name) || name.endsWith(":open") && name !== "visits/visit:open")).toEqual([]);
  await expect(page).toHaveURL(/scope(=|%3D)today/);
});

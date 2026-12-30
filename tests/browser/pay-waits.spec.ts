import { expect, test, type Page } from "@playwright/test";

/*
 * How many answers in a row a cashier waits for while a payment is taken (slow-line.ts): from the tap on a method to what
 * to collect, and from Confirm to the receipt. Each is one save, whatever the server does inside it.
 */
type Read = { name: string; wave: number; asked: number; answered?: number };
type Desk = { fixtureReads: Read[]; startReads: () => void; payDesk: { fixtureRows(table: string): Promise<Record<string, unknown>[]> } };

async function open(page: Page, query: string) {
  await page.setViewportSize({ width: 1180, height: 820 });
  await page.goto(`/tests/browser/pay-desk.html?net=80&${query}`);
  await page.locator("[data-fixture-ready]").waitFor();
  const panel = page.getByRole("complementary", { name: "Order", exact: true });
  await expect(panel.getByRole("button", { name: "Card", exact: true })).toBeEnabled();
  // The panel's own code is fetched while nothing goes on.
  await page.waitForLoadState("networkidle");
  return panel;
}
/** The answers waited for one after another until `selector` is on screen, and the saves among them. */
async function waited(page: Page, tap: () => Promise<void>, selector: string) {
  await page.evaluate(() => (window as unknown as Desk).startReads());
  await tap();
  const reads = await (await page.waitForFunction((shown) => {
    const { fixtureReads } = window as unknown as Desk;
    return document.querySelector(shown) ? fixtureReads.filter((read) => read.answered !== undefined).map(({ name, wave }) => ({ name, wave })) : null;
  }, selector, { polling: "raf" })).jsonValue();
  return { waits: Math.max(0, ...reads!.map((read) => read.wave)), saves: reads!.filter((read) => /^pos\/commands\/(?!resume)/.test(read.name)).map((read) => read.name.split(":")[1]) };
}

// A product first asks what is on hand, before any payment begins.
for (const [what, query, method, confirm, before] of [
  ["cash", "", /^Cash/, /^Confirm · ฿1,200 cash received/, 1], ["card", "", "Card", "Confirm ฿1,200", 1], ["a product by card", "scenario=tote", "Card", "Confirm ฿1,900", 2],
] as const) {
  test(`${what}: one save until it says what to collect, one more until the receipt`, async ({ page }) => {
    const panel = await open(page, query);
    const tap = await waited(page, () => panel.getByRole("button", { name: method, ...(typeof method === "string" ? { exact: true } : {}) }).first().click(), "[data-testid=pay-instruction]");
    expect(tap).toEqual({ waits: before, saves: ["startAndArm"] });
    const paid = await waited(page, () => panel.getByRole("button", { name: confirm }).click(), "[data-testid=receipt-screen]");
    expect(paid).toEqual({ waits: 1, saves: ["recordAndSettle"] });
  });
}

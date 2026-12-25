import { expect, test, type Page } from "@playwright/test";
import { VISIT_PEOPLE, type VisitPerson } from "../support/visit-people";

/*
 * A customer's profile as each of the seven people of the fixture, page switched on and off. The pages may only ask
 * the server for what this person may see: one refused read used to take the whole profile down.
 * With the page on, someone with a list finds the profile on the visit page's Profile tab; its Transactions and
 * Balances tabs lead to the page's own tabs from there, so those two are only tapped with the page off.
 */
test.use({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true });

type Fixture = { as(person: string, href: string): void; customers: Record<string, string>; refused: string[] };
const fixture = <T,>(page: Page, read: (fixture: Fixture) => T) => page.evaluate(`(${read.toString()})(window.visitFixture)`) as Promise<T>;
const at = (page: Page) => page.evaluate(() => document.body.dataset.navigation ?? "");

async function openProfile(page: Page, person: VisitPerson, switches: "on" | "off", first = "nicha") {
  await page.goto(`/tests/browser/customer-visit.html?path=${encodeURIComponent("/admin")}&as=${person}&switches=${switches}`);
  await page.locator(`[data-signed-in=${person}]`).waitFor({ state: "attached" });
  const id = await page.evaluate((name) => (window as unknown as { visitFixture: Fixture }).visitFixture.customers[name], first);
  await page.evaluate(([who, href]) => (window as unknown as { visitFixture: Fixture }).visitFixture.as(who, href), [person, `/admin/customers/${id}?tab=profile`] as const);
  return id;
}

/** Everything that is there: each tab, the contact, the history. Nothing on it failed, and nothing asked was refused. */
async function readsAll(page: Page, onVisitPage: boolean) {
  const seen: string[] = [];
  const tabs = page.getByRole("tablist", { name: "Customer profile" }).getByRole("tab");
  await expect(tabs.first()).toBeVisible();
  for (const tab of await tabs.all()) {
    const name = (await tab.textContent())!.replace(/,.*$/, "");
    seen.push(name);
    if (onVisitPage && (name === "Transactions" || name === "Balances")) continue;
    await tab.tap();
    await expect(tab).toHaveAttribute("aria-selected", "true");
    await expect(page.getByRole("status", { name: /Loading/ }).or(page.getByText("Loading…"))).toHaveCount(0);
  }
  const more = page.getByRole("button", { name: /Show (contact|history)/ });
  while (await more.count()) await more.first().tap();
  await expect(page.getByText(/^Loading/)).toHaveCount(0);
  await expect(page.getByText(/Couldn.t (load|check)/)).toHaveCount(0);
  expect(await fixture(page, (it) => it.refused)).toEqual([]);
  return seen;
}

const EVERY_TAB = ["Transactions", "Balances", "Activity", "Details"];
const TABS: Record<VisitPerson, string[] | null> = {
  owner: EVERY_TAB,
  // Their lists: contact and activity come with "Add bookings", money and balances with "See money".
  nurse: ["Activity", "Details"], doctor: ["Details"], therapist: ["Details"], frontdesk: EVERY_TAB,
  // No list: no customer pages, as today.
  manager: null, cashier: null,
};

for (const person of Object.keys(VISIT_PEOPLE) as VisitPerson[]) {
  test(`${person}: the profile opens whole, or not at all`, async ({ page }) => {
    for (const switches of ["on", "off"] as const) {
      const id = await openProfile(page, person, switches);
      const tabs = switches === "on" || person === "owner" ? TABS[person] : null;
      if (!tabs) {
        await expect.poll(() => at(page), `${person}, ${switches}`).toMatch(/^\/admin\/(today|checkout)$/);
        await expect(page.getByRole("tablist", { name: "Customer profile" })).toHaveCount(0);
        continue;
      }
      await expect(page.getByRole("heading", { name: "Nicha Sutham" })).toBeVisible();
      // On the new page the money is its own tab; Profile keeps what the two other tabs show.
      const shown = switches === "on" ? tabs.filter((tab) => tab === "Activity" || tab === "Details") : tabs;
      expect(await readsAll(page, switches === "on"), `${person}, ${switches}`).toEqual(shown);
      expect(await at(page)).toContain(id);
      await page.screenshot({ path: test.info().outputPath(`${person}-${switches}.png`), fullPage: true });
    }
  });
}

test("a customer without a visit today says so to someone whose list reaches today only", async ({ page }) => {
  await openProfile(page, "therapist", "on", "priya");
  await expect(page.getByText(/This customer isn’t open to you today/)).toBeVisible();
  await expect(page.getByText(/Priya/)).toHaveCount(0);
  await page.getByRole("link", { name: "Back to customers" }).tap();
  await expect(page.getByRole("link", { name: /Nicha Sutham/ }).first()).toBeVisible();
  // The address every link to a customer uses opens the Visit tab, which says the same without a name.
  const id = await page.evaluate(() => (window as unknown as { visitFixture: Fixture }).visitFixture.customers.priya);
  await page.evaluate((href) => (window as unknown as { visitFixture: Fixture }).visitFixture.as("therapist", href), `/admin/customers/${id}`);
  await expect(page.getByText(/open customers who have a visit today/)).toBeVisible();
  await expect(page.getByText(/Priya/)).toHaveCount(0);
});

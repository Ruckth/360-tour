import { expect, test } from "@playwright/test";

/* The fixture behind the customer visit work: it opens on invented people, and each desk role sees what it sees today. */
const open = (query: string) => `/tests/browser/customer-visit.html?${query}`;
/** The first database of a new test server loads every Convex function: over 5 seconds on a busy computer. */
const FIRST_LOAD = { timeout: 20_000 };

test("the owner sees today's invented customers", async ({ page }) => {
  await page.goto(open("path=/admin/customers"));
  await expect(page.getByRole("link", { name: /Somchai Wattana/ }).or(page.getByText("Somchai Wattana")).first()).toBeVisible(FIRST_LOAD);
  await page.evaluate(() => (window as unknown as { visitFixture: { as(person: string, href: string): void } }).visitFixture.as("owner", "/admin/staff/calendar"));
  await expect(page.getByRole("button", { name: /Walk-in guest/ }).first()).toBeVisible();
});

test("a cashier keeps today's rules: Checkout and no Customers", async ({ page }) => {
  await page.goto(open("path=/admin/checkout&as=cashier"));
  await expect(page.locator("[data-signed-in=cashier]")).toBeAttached(FIRST_LOAD);
  await expect(page.getByRole("link", { name: "Customers" })).toHaveCount(0);
});

test("switches=on turns the page on for this database only, with the preview's lists", async ({ page }) => {
  // The server answers: a therapist with a list has no till.
  await page.goto(open("path=/admin/checkout&as=therapist&switches=on"));
  await expect(page.locator("[data-signed-in=therapist]")).toBeAttached(FIRST_LOAD);
  // They land on their own customers instead.
  await expect(page.getByText("Today’s customers")).toBeVisible();
  await expect(page.getByRole("link", { name: "Checkout" })).toHaveCount(0);
  await page.goto(open("path=/admin/checkout&as=therapist"));
  await expect(page.locator("[data-signed-in=therapist]")).toBeAttached(FIRST_LOAD);
  await expect(page.getByRole("heading", { name: "Checkout", level: 1 })).toBeVisible();
});

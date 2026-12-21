import { clerk } from "@clerk/testing/playwright";
import { ConvexHttpClient } from "convex/browser";
import { api } from "../../convex/_generated/api";
import { signedInBackend } from "./backend";
import { expect, test, type Page } from "./fixtures";

/*
 * Customers redesign PR 6 · a cashier opens the linked customer's quick view from Checkout, adds a tag
 * from the shared list (no Create), and sees no amounts beyond what open bills owe.
 */

async function signInCashier(page: Page) {
  await page.goto("/admin/chats");
  await clerk.signIn({ page, emailAddress: process.env.E2E_CASHIER_EMAIL! });
  const token = await page.evaluate(async () => window.Clerk.session!.getToken({ template: "convex" }));
  const url = process.env.NEXT_PUBLIC_CONVEX_URL!;
  expect(new URL(url).hostname).toBe("127.0.0.1");
  const client = new ConvexHttpClient(url);
  client.setAuth(token!);
  return client;
}

test.afterEach(async ({ page }) => {
  await clerk.signOut({ page }).catch(() => undefined);
});

test("a cashier opens the customer's quick view from Checkout and adds a tag from the list", async ({ page }) => {
  const owner = await signedInBackend(page);
  const token = crypto.randomUUID().slice(0, 8);
  const name = `Quick ${token}`;
  const tagName = `Desk ${token}`;
  const customerId = await owner.mutation(api.pos.customers.createCustomer, { name, phone: "081 234 4821", email: `quick-${token}@example.com`, notes: `Private ${token}` });
  await owner.mutation(api.pos.customerTags.createTag, { name: tagName.slice(0, 32), color: "teal" });
  await clerk.signOut({ page }).catch(() => undefined);

  const cashier = await signInCashier(page);
  const catalog = await cashier.query(api.pos.catalog.stableCatalog, {});
  const { orderId } = await cashier.mutation(api.pos.commands.addItem.addItem, { customerId, item: { kind: "service", serviceId: catalog.services[0]._id } });
  await page.goto(`/admin/checkout?order=${orderId}`);

  await page.getByRole("button", { name: `Customer: ${name}. Change customer` }).click();
  await page.getByRole("button", { name: "Quick view", exact: true }).click();
  const panel = page.getByTestId("customer-quick-view");
  await expect(panel.getByRole("heading", { name })).toBeVisible();
  // Masked contact, no full profile, no notes, no profile tabs.
  await expect(panel).toContainText("Phone ending 4821");
  await expect(panel).not.toContainText(`quick-${token}@example.com`);
  await expect(panel).not.toContainText(`Private ${token}`);
  await expect(panel.getByRole("link", { name: /Open full profile/ })).toHaveCount(0);
  await expect(panel.getByRole("tab", { name: "Transactions" })).toHaveCount(0);

  // Open bills: the sale itself, with what is due and nothing else.
  await panel.getByRole("tab", { name: /Open bills/ }).click();
  await expect(panel.getByRole("list", { name: "Open bills" })).toContainText("Due ฿");
  await expect(panel).not.toContainText("Lifetime spend");

  // Tags from the shared list only.
  await panel.getByRole("button", { name: "Tag" }).click();
  const box = page.getByRole("combobox", { name: "Find a tag" });
  await box.fill("Brand new tag");
  await expect(page.getByRole("option", { name: /Create/ })).toHaveCount(0);
  await box.fill(token);
  await page.getByRole("option", { name: tagName.slice(0, 32) }).click();
  await expect(panel.getByRole("group", { name: "Tags" })).toContainText(tagName.slice(0, 32));
});

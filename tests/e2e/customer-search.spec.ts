import { api } from "../../convex/_generated/api";
import { signedInBackend } from "./backend";
import { expect, test } from "./fixtures";

test("staff find a customer by the last digits of their phone, from the list and its suggestions", async ({ page }) => {
  const owner = await signedInBackend(page);
  const name = `Guest ${crypto.randomUUID()}`;
  // Six random trailing digits, so the 6-digit ending is this customer's alone.
  const tail = String(Math.floor(Math.random() * 900_000) + 100_000);
  await owner.mutation(api.pos.customers.createCustomer, { name, phone: `081${tail.slice(0, 1)}${tail}` });

  await page.goto("/admin/customers");
  const search = page.getByRole("combobox", { name: "Search customers by name, phone or email" });
  await expect(search).toBeVisible();
  await page.keyboard.press("/");
  await expect(search).toBeFocused();
  await search.fill(tail);

  // The suggestion says why it matched; the list below lists the same customer.
  const suggestion = page.getByRole("option", { name: new RegExp(name) });
  await expect(suggestion).toContainText(`phone ends ${tail.slice(-4)}`);
  const row = page.getByRole("link", { name, exact: true });
  await expect(row).toBeVisible();

  await search.press("ArrowDown");
  await search.press("Enter");
  await expect(page).toHaveURL(/\/admin\/customers\/[a-z0-9]+$/);
  await expect(page.getByRole("heading", { name })).toBeVisible();
});

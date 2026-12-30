import type { Locator } from "@playwright/test";

/** A Balances row's ⋯. */
export const moreActions = (row: Locator) => row.getByRole("button", { name: /^More actions/ });

/** Does a Balances row's job from its ⋯. Each press waits at most `timeout`. */
export async function rowAction(row: Locator, name: string, { press = "tap", timeout }: { press?: "tap" | "click"; timeout?: number } = {}) {
  await moreActions(row)[press]({ timeout });
  await row.page().getByRole("menuitem", { name, exact: true })[press]({ timeout });
}

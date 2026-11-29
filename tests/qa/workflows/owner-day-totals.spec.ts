import { expect, test } from "../capture";
import { ownerDayTotals } from "../personas";
import { seedStay } from "../seed";

const [overview, balanceDue, stayBalance] = ownerDayTotals.checkpoints;

test("Owner reviews today's activity and balances due", { tag: "@wf-owner-day-totals" }, async ({ browser, capture }, testInfo) => {
  const { page, setup, step } = await capture();
  const { guestName } = await setup(() => seedStay(browser, "owner", testInfo.repeatEachIndex));
  const balance = page.getByRole("region", { name: "Hotel", exact: true }).getByRole("link", { name: "Balance due", exact: true });
  const stay = page.getByRole("list", { name: "Balance due", exact: true }).getByRole("button", { name: new RegExp(guestName) });

  await step(overview, async () => {
    await page.goto("/admin/today");
    await expect(page.getByText(/Bangkok business date/)).toBeVisible();
    await expect(balance.getByRole("status")).toHaveText(/^\d/);
  });
  await step(balanceDue, async () => {
    await balance.click();
    await expect(page.getByRole("button", { name: /^Balance due .*THB/ })).toBeVisible();
    await expect(stay).toBeVisible();
  });
  await step(stayBalance, async () => {
    await stay.click();
    await expect(page.getByRole("dialog", { name: guestName })).toBeVisible();
  });
});

import { expect, test } from "../capture";
import { cashierBookingCharge } from "../personas";
import { seedStay } from "../seed";

const [checkout, findBooking, reviewStay, reviewCash, receipt] = cashierBookingCharge.checkpoints;

test("Cashier charges a stay at checkout", { tag: "@wf-cashier-booking-charge" }, async ({ browser, capture }, testInfo) => {
  const { page, setup, step } = await capture();
  const stay = await setup(() => seedStay(browser, "cashier", testInfo.repeatEachIndex));
  const addBooking = page.getByRole("button", { name: "Add booking", exact: true });
  const picker = page.getByRole("dialog", { name: "Add a booking" });
  const match = picker.getByRole("listitem").filter({ hasText: stay.guestName });
  const order = page.getByRole("complementary", { name: "Order", exact: true });
  const cash = order.getByRole("group", { name: "Cash payment", exact: true });
  const confirm = cash.getByRole("button", { name: /^Confirm cash · ฿[\d,.]+ received · no change$/ });

  await step(checkout, async () => {
    await page.goto("/admin/checkout");
    await expect(addBooking).toBeEnabled();
  });
  await step(findBooking, async () => {
    await addBooking.click();
    await picker.getByRole("textbox", { name: "Search bookings" }).fill(stay.guestName);
    await expect(match).toBeVisible();
  });
  await step(reviewStay, async () => {
    await match.getByRole("button", { name: "Add", exact: true }).click();
    await expect(picker).toBeHidden();
    await expect(order.getByTestId("order-due")).toBeVisible();
  });
  await step(reviewCash, async () => {
    await order.getByRole("button", { name: /^Cash(?: ฿[\d,.]+)?$/ }).click();
    await cash.getByRole("button", { name: "Exact", exact: true }).click();
    await expect(confirm).toBeEnabled();
  });
  await step(receipt, async () => {
    await confirm.click();
    await expect(page.getByRole("article", { name: "Receipt", exact: true })).toContainText("Booking:");
  });
});

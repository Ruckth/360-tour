import { expect, test } from "../capture";
import { managerRefundApprove } from "../personas";
import { seedRefundApproval } from "../seed";

const [approvals, review, approve, receipt] = managerRefundApprove.checkpoints;

test("Manager approves a cashier's refund request", { tag: "@wf-manager-refund-approve" }, async ({ browser, capture }, testInfo) => {
  const { orderId, reason } = await seedRefundApproval(browser, testInfo.repeatEachIndex);
  const { page, step } = await capture();
  const approvalsButton = page.getByTestId("approvals-button");
  const panel = page.getByRole("dialog", { name: "Approvals" });
  const request = panel.getByTestId("approval-request").filter({ hasText: reason });

  await step(approvals, async () => {
    await page.goto("/admin/checkout");
    await expect(approvalsButton).toContainText("1 waiting");
  });
  await step(review, async () => {
    await approvalsButton.click();
    await expect(request.getByRole("button", { name: "Approve", exact: true })).toBeVisible();
  });
  await step(approve, async () => {
    await request.getByRole("button", { name: "Approve", exact: true }).click();
    await expect(page.getByText(/^Approved refund /)).toBeVisible();
  });
  await step(receipt, async () => {
    await page.goto(`/admin/receipt/${orderId}`);
    await expect(page.getByTestId("receipt-status")).toHaveText("Refunded");
  });
});

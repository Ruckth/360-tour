import { describe, expect, it } from "vitest";
import { canSpendVoucher } from "convex/shared/commerce/eligibility";
import { creditAmounts } from "@/components/checkout/OrderCredit";
import { deskStep, funded, stillToCharge } from "@/components/checkout/pay-desk-rules";
import { destinations } from "@/components/checkout/returns-desk";
import { destinationText } from "@/components/checkout/returns-desk-copy";
import type { PaymentAttemptView } from "@/components/checkout/backend";

const attempt = (extra: Partial<PaymentAttemptView> = {}) => ({
  attemptId: "a1", orderId: "o1", status: "collecting", ownerRevision: 0, tillLabel: "", staffName: "", mine: true, due: 100000,
  legs: [], vouchers: [], refusal: null, recovery: null, startedAt: 0, ...extra,
}) as unknown as PaymentAttemptView;

describe("prepaid credit at Checkout (Customers Phase 4c)", () => {
  it("uses what the payer holds, at most what is due, only on rows credit can pay", () => {
    const bill = { lines: [], totals: { due: 30000 } };
    expect(creditAmounts({ available: 50000, goodwill: 0 }, bill).applied).toBe(30000);
    expect(creditAmounts({ available: 20000, goodwill: 0 }, bill).applied).toBe(20000);
    expect(creditAmounts({ available: 0, goodwill: 0 }, bill).applied).toBe(0);
    expect(canSpendVoucher([{ kind: "extra" }, { kind: "service" }])).toBe(true);
    expect(canSpendVoucher([{ kind: "extra" }, { kind: "voucher" }])).toBe(false);
    expect(canSpendVoucher([{ kind: "booking" }])).toBe(false);
    expect(canSpendVoucher([])).toBe(false);
    expect(canSpendVoucher([{ kind: "product" }], "linked-stay")).toBe(false);
    expect(canSpendVoucher([{ kind: "service", coverage: {} }])).toBe(false);
    expect(canSpendVoucher([{ kind: "service", coverage: {} }, { kind: "product" }])).toBe(true);
  });

  it("counts credit with vouchers in what is still to charge, and settles once credit covers the bill", () => {
    const paidByCredit = attempt({ credit: { paid: 60000, goodwill: 10000 } });
    expect(funded(paidByCredit)).toEqual([{ paid: 60000, goodwill: 10000 }]);
    expect(stillToCharge(paidByCredit, 100000)).toBe(30000);
    expect(deskStep(attempt({ credit: { paid: 100000, goodwill: 0 } }), new Set())).toEqual({ kind: "settle" });
    expect(deskStep(paidByCredit, new Set())).toEqual({ kind: "plan" });
    // Without credit, as before.
    expect(stillToCharge(attempt(), 100000)).toBe(100000);
  });

  it("names a return to credit by amount only", () => {
    const list = destinations({ external: null, voucherCredits: [], creditReturns: [{ paid: 20000, goodwill: 5000 }] });
    expect(list).toEqual([{ kind: "credit", amount: 25000 }]);
    expect(destinationText(list[0])).toBe("฿250 back to credit");
  });
});

describe("shared receipt text", () => {
  it("lists prepaid credit beside the other payments", async () => {
    const { receiptText } = await import("@/components/checkout/checkout-ui");
    const view = {
      order: { _id: "o1", title: "Order #1", status: "paid", receiptNumber: 7, paidAt: Date.UTC(2026, 11, 1), revision: 1 },
      lines: [], payments: [{ _id: "p1", method: "cash", amount: 4000 }],
      totals: { subtotal: 10000, total: 10000, vat: 654, due: 0, deposit: 0, coupon: 0 }, receiptCustomer: null,
      creditPayments: [{ _id: "c1", amount: 6000 }],
    } as unknown as Parameters<typeof receiptText>[0];
    const text = receiptText(view, "Resort");
    expect(text).toContain("Prepaid credit  ฿60");
    expect(text).toContain("฿40");
  });
});

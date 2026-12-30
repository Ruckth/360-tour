import { convexTest } from "convex-test";
import { createHarness } from "../../convex/testing/harness";
// The cashier's "over your limit" hint must agree with the server's refusal, satang for satang.
import { describe, expect, it } from "vitest";
import type { LineDiscount } from "convex/shared/orderMath";
import { type StaffActor } from "convex/auth/model";
import { DEFAULT_CASHIER_RULES, staffCapabilities } from "convex/shared/staffTypes";
import { approvalAsk, discountOverLimit, formatPercent, type ApprovalView } from "@/components/checkout/staff-approvals";
import { assertCashierDiscount } from "convex/pos/private/checkoutAccess";

const cashier = { role: "cashier", email: "mint@example.com", tokenIdentifier: "mint", capabilities: staffCapabilities("cashier") } as StaffActor;
type Line = { unitPrice: number; qty: number; catalogUnitPrice?: number; priceOverride?: { price: number }; couponDiscount?: number };

/** What the server does with this discount: null when allowed, else the amount it reports. */
async function server(line: Line, discount: LineDiscount, limit: number) {
  try {
    const backend = createHarness(convexTest);
    await backend.run(async ctx => {
      await ctx.db.insert('cashierRules', { key: 'default', ...DEFAULT_CASHIER_RULES, discountLimitPercent: limit, updatedAt: 1, updatedByEmail: 'test' });
      await assertCashierDiscount(ctx, cashier, { ...line, discount });
    });
    return null;
  } catch (err) {
    const data = (err as { data?: { code?: string; amount?: number } }).data;
    expect(data?.code).toBe("NEEDS_APPROVAL");
    return data!.amount!;
  }
}
async function agree(line: Line, discount: LineDiscount, limit = 1000) {
  const hint = discountOverLimit(line, discount, { discountLimitPercent: limit });
  const refused = await server(line, discount, limit);
  expect(hint?.amount ?? null).toBe(refused);
  return hint;
}

describe("cashier discount limit hint", () => {
  const massage = { unitPrice: 100000, qty: 1 };

  it("allows exactly 10% and asks a manager for 0.01 over, in baht", async () => {
    expect(await agree(massage, { type: "amount", value: 10000 })).toBeNull();
    expect(await agree(massage, { type: "amount", value: 10001 })).toEqual({ amount: 10001, limitPercent: 1000 });
  });

  it("allows exactly 10% and asks a manager for 0.01 over, in percent", async () => {
    expect(await agree(massage, { type: "percent", value: 1000 })).toBeNull();
    // 10.01% of ฿1,000 is ฿100.10.
    expect(await agree(massage, { type: "percent", value: 1001 })).toEqual({ amount: 10010, limitPercent: 1000 });
  });

  it("rounds the limit to the satang the way the server does", async () => {
    // 10% of ฿10.05 is ฿1.005, so ฿1.01 is allowed and ฿1.02 is not.
    const tea = { unitPrice: 1005, qty: 1 };
    expect(await agree(tea, { type: "amount", value: 101 })).toBeNull();
    expect(await agree(tea, { type: "amount", value: 102 })).not.toBeNull();
    expect(await agree(tea, { type: "percent", value: 1000 })).toBeNull();
  });

  it("counts the quantity, a price change and a higher catalog baseline, but not the coupon", async () => {
    const nights = { unitPrice: 45000, qty: 3 };
    expect(await agree(nights, { type: "amount", value: 13500 })).toBeNull();
    expect(await agree(nights, { type: "amount", value: 13501 })).not.toBeNull();
    // A ฿950 override on a ฿1,000 row already uses ฿50 of the ฿100 allowance.
    const repriced = { unitPrice: 100000, qty: 1, priceOverride: { price: 95000 } };
    expect(await agree(repriced, { type: "amount", value: 5000 })).toBeNull();
    expect(await agree(repriced, { type: "amount", value: 5001 })).toEqual({ amount: 10001, limitPercent: 1000 });
    // A lower stored price can't hide a reduction from the catalog price.
    const lowered = { unitPrice: 90000, catalogUnitPrice: 100000, qty: 1 };
    expect(await agree(lowered, { type: "amount", value: 1 })).not.toBeNull();
    const withCoupon = { unitPrice: 100000, qty: 1, couponDiscount: 30000 };
    expect(await agree(withCoupon, { type: "amount", value: 10000 })).toBeNull();
  });

  it("follows other limits, including two decimals and zero", async () => {
    expect(await agree(massage, { type: "amount", value: 12500 }, 1250)).toBeNull();
    expect(await agree(massage, { type: "amount", value: 12501 }, 1250)).not.toBeNull();
    expect(await agree(massage, { type: "percent", value: 1234 }, 1234)).toBeNull();
    expect(await agree(massage, { type: "amount", value: 1 }, 0)).not.toBeNull();
    expect(await agree(massage, { type: "amount", value: 0 }, 0)).toBeNull();
  });

  it("ignores a value that isn't a discount yet", () => {
    expect(discountOverLimit(massage, { type: "amount", value: Number.NaN }, { discountLimitPercent: 1000 })).toBeNull();
  });
});


it("rounds the approval ask to one decimal without changing the discount or its exact limit display", () => {
  const request: Pick<ApprovalView, "payload" | "amount" | "percent"> = {
    payload: { kind: "discount", lineId: "line" as Extract<ApprovalView["payload"], { kind: "discount" }>["lineId"], discount: { type: "percent", value: 1667 } },
    amount: 10000,
    percent: 1667,
  };
  expect(approvalAsk(request)).toBe("asks for a ฿100 discount (16.7%)");
  expect(approvalAsk({ ...request, percent: 1500 })).toBe("asks for a ฿100 discount (15%)");
  expect(request.payload).toMatchObject({ discount: { value: 1667 } });
  expect(request.percent).toBe(1667);
  expect(formatPercent(1667)).toBe("16.67");
});

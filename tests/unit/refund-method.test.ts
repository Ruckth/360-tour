import { expect, it } from "vitest";
import { defaultRefundMethod } from "@/components/checkout/refunds";
import { bookingRefundSources, usualRefundMethod } from "@/components/admin/BookingRefundSource";

it("a refund starts on the way the money came in", () => {
  expect(["cash", "promptpay", "card", "transfer", "other"].map((method) => usualRefundMethod({ origin: "desk", method }))).toEqual(["cash", "promptpay", "card", "transfer", "other"]);
  expect(usualRefundMethod({ origin: "online", method: "card" })).toBe("stripe");
  // Nothing is known of how it came in, or it can't go back that way.
  expect([undefined, { origin: "desk", method: "unrecorded" }, { origin: "pos", method: "voucher" }].map(usualRefundMethod)).toEqual(["cash", "cash", "cash"]);
});

it("each payment of a booking brings its own", () => {
  const payment = (id: string, origin: string, method: string) => ({ _id: id, origin, method, status: "recorded", refundable: 100, amount: 100, currency: "THB", effectiveAt: 0 });
  expect(bookingRefundSources({ payments: [payment("p1", "desk", "card"), payment("p2", "online", "stripe")] } as never).map((source) => source.method)).toEqual(["card", "stripe"]);
});

it("a row's refund starts on a way that still has the money, never on cash the drawer did not take", () => {
  const paymentRecord = { tenders: [{ method: "cash", amount: 600 }, { method: "card", amount: 400 }] } as never;
  const start = (amount: number, refundWays?: { method: string; amount: number }[]) => defaultRefundMethod({ paymentRecord, refundWays } as never, amount);
  expect(start(500)).toBe("cash");
  expect(start(500, [{ method: "cash", amount: 600 }, { method: "card", amount: 400 }])).toBe("cash");
  // Cash went back before: ฿2 of it is left.
  expect(start(300, [{ method: "card", amount: 400 }, { method: "cash", amount: 200 }])).toBe("card");
  expect(start(500, [{ method: "cash", amount: 450 }, { method: "card", amount: 400 }])).toBe("card");
});

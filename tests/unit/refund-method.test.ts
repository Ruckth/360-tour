import { expect, it } from "vitest";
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

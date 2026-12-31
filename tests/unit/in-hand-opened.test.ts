import type { Doc } from "convex/_generated/dataModel";
import { resortDateTime } from "convex/shared/time";
import { describe, expect, it } from "vitest";
import { canMove } from "@/lib/admin/in-hand/calendar";
import { holdsMoney, moneyWords, nextStep } from "@/lib/admin/in-hand/opened";

const now = resortDateTime("2030-03-06", "12:00");
const visit = (fields: Partial<Doc<"appointments">> = {}) => ({
  status: "booked", start: resortDateTime("2030-03-06", "13:00"), price: 1200_00, currency: "THB", paymentStatus: "unpaid", ...fields,
}) as Doc<"appointments">;
const range = { dueNow: 300_00, minimum: 1000_00, maximum: 2000_00 } as Doc<"appointments">["rangeOffer"];
const session = {} as Doc<"appointments">["coverage"];

describe("the next step of a booking that was tapped", () => {
  it.each([
    ["booked today", {}, "Mark arrived"],
    ["here", { status: "arrived" }, "Start service"],
    ["being massaged", { status: "in_service" }, "Complete"],
    ["done and not paid", { status: "completed" }, "Take payment ฿1,200"],
    ["done, and it goes on the villa's bill", { status: "completed", payPlan: "villa_bill" }, undefined],
    ["done and paid", { status: "completed", paymentStatus: "paid", amountPaid: 1200_00 }, undefined],
    ["booked for tomorrow", { start: resortDateTime("2030-03-07", "09:00") }, undefined],
    ["yesterday's, never marked", { start: resortDateTime("2030-03-05", "09:00") }, "Mark arrived"],
    ["waits for its deposit", { rangeOffer: range, amountPaid: 0 }, "Take the deposit"],
    ["done, its price still open", { status: "completed", rangeOffer: range, amountPaid: 300_00 }, "Set the final price"],
    ["cancelled", { status: "cancelled" }, "Book again"],
    ["nobody came", { status: "no_show" }, "Book again"],
    ["cancelled, and it was paid", { status: "cancelled", paymentStatus: "paid", amountPaid: 1200_00 }, "Give back ฿1,200"],
    ["cancelled, and paid with a session", { status: "cancelled", paymentStatus: "paid", coverage: session }, "Give the session back"],
    ["cancelled, and all is given back", { status: "cancelled", paymentStatus: "refunded", amountPaid: 1200_00, amountRefunded: 1200_00 }, "Book again"],
  ] as [string, Partial<Doc<"appointments">>, string | undefined][])("%s", (_, fields, label) => {
    expect(nextStep(visit(fields), now)?.label).toBe(label);
  });

  it("says what is to pay, with the plan, and what is still with the resort", () => {
    expect(moneyWords(visit({ payPlan: "villa_bill" }))).toBe("฿1,200 to pay · On the villa bill");
    expect(moneyWords(visit({ paymentStatus: "paid", amountPaid: 1200_00 }))).toBe("Paid");
    expect(moneyWords(visit({ status: "cancelled" }))).toBe("");
    expect(moneyWords(visit({ status: "cancelled", paymentStatus: "paid", amountPaid: 1200_00, amountRefunded: 200_00 }))).toBe("฿1,000 was paid");
    expect(holdsMoney(visit())).toBe(false);
    expect(holdsMoney(visit({ amountPaid: 300_00 }))).toBe(true);
  });

  it("moves what is still to come today or later, and leaves the past to the full page", () => {
    expect(canMove(visit({ start: resortDateTime("2030-03-06", "09:00") }), now)).toBe(true);
    expect(canMove(visit({ status: "arrived" }), now)).toBe(true);
    expect(canMove(visit({ start: resortDateTime("2030-03-05", "09:00") }), now)).toBe(false);
    expect(canMove(visit({ status: "in_service" }), now)).toBe(false);
    expect(canMove(visit({ status: "cancelled" }), now)).toBe(false);
  });
});

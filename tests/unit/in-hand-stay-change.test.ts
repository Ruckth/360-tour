import { describe, expect, it } from "vitest";
import { agreedFor, changeArgs, changedPrice, keptPrice, type StayDetail } from "@/lib/admin/in-hand/stay-change";
import { hasArrived, isAhead } from "@/lib/admin/in-hand/nights";

/* What a stay costs once it moves or gets longer: the villa's own price from the server, or the one it had. */

const own = { total: 2550000, currency: "THB", nights: 3, priceOverride: null };
const agreed = { ...own, total: 2100000, priceOverride: { total: 2100000, reason: "Came back" } };
const here = (total: number, currency = "THB") => ({ total, currency });

describe("the old price", () => {
  it("is kept for as many nights; for more or fewer at the villa's own price there is none", () => {
    expect(keptPrice(own, 3)).toBe(2550000);
    expect(keptPrice(own, 4)).toBeNull();
    expect(keptPrice(own, 2)).toBeNull();
  });
  it("goes night by night when it was agreed, never below zero", () => {
    expect(keptPrice(agreed, 4)).toBe(2800000);
    expect(keptPrice(agreed, 2)).toBe(1400000);
    expect(agreedFor(100, 3, 1)).toBeGreaterThanOrEqual(0);
    for (const total of [1, 99, 100, 1000001]) for (const had of [1, 2, 3, 7]) for (let nights = 1; nights <= 10; nights++) {
      const price = agreedFor(total, had, nights);
      expect(price).toBeGreaterThanOrEqual(0);
      expect(Number.isInteger(price)).toBe(true);
      // As many nights cost what was agreed, and one more never costs less.
      if (nights === had) expect(price).toBe(total);
      expect(agreedFor(total, had, nights + 1)).toBeGreaterThanOrEqual(price);
    }
  });
});

describe("what is charged and sent", () => {
  it("the villa's own price, with the old one on offer", () => {
    expect(changedPrice(own, { nights: 3, here: here(3600000), keep: false, from: "Garden Villa" })).toEqual({ total: 3600000, currency: "THB", offers: true, args: { expectedPrice: here(3600000) } });
  });
  it("a kept price is a price of its own, and says where it came from", () => {
    expect(changedPrice(own, { nights: 3, here: here(3600000), keep: true, from: "Garden Villa" })).toMatchObject({ total: 2550000, args: { expectedPrice: here(2550000), priceOverride: { total: 2550000, reason: "Same price as before the move from Garden Villa" } } });
    expect(changedPrice(agreed, { nights: 4, here: here(4800000), keep: true, from: "Garden Villa" })).toMatchObject({ total: 2800000, args: { priceOverride: { total: 2800000, reason: "Came back" } } });
  });
  it("an agreed price that isn't kept is taken off in so many words", () => {
    expect(changedPrice(agreed, { nights: 3, here: here(3600000), keep: false, from: "Garden Villa" })?.args).toEqual({ expectedPrice: here(3600000), priceOverride: null });
  });
  it("nothing to offer when both are the same or in another currency, and nothing at all without an answer", () => {
    expect(changedPrice(own, { nights: 3, here: here(2550000), keep: false, from: "x" })?.offers).toBe(false);
    expect(changedPrice(own, { nights: 3, here: here(90000, "USD"), keep: false, from: "x" })?.offers).toBe(false);
    expect(changedPrice(own, { nights: 3, here: null, keep: false, from: "x" })).toBeNull();
    // More nights at the villa's own price can't be kept, so ticked or not it is the villa's.
    expect(changedPrice(own, { nights: 4, here: here(3400000), keep: true, from: "x" })).toMatchObject({ total: 3400000, offers: false });
  });
  it("everything about the guest goes back as it is stored", () => {
    const stay = { _id: "b1", revision: 7, guests: 3, guestName: "Maya Lin", guestPhone: "+66812345678", guestEmail: "" } as unknown as StayDetail;
    expect(changeArgs(stay, { villaId: "v2" as never, from: "2026-11-13", to: "2026-11-16" }, { notifyGuest: false })).toEqual({
      bookingId: "b1", expectedRevision: 7, propertyId: "v2", checkIn: "2026-11-13", checkOut: "2026-11-16", guests: 3, guestName: "Maya Lin", guestPhone: "+66812345678", guestEmail: undefined, notifyGuest: false,
    });
  });
});

describe("which stays can still change", () => {
  const today = "2026-11-12", stay = (more: object) => ({ status: "confirmed", checkIn: "2026-11-10", checkOut: "2026-11-12", ...more });
  it("the last day still counts, for one more night; a stay that is over or cancelled doesn't", () => {
    expect(isAhead(stay({}), today)).toBe(true);
    expect(isAhead(stay({ checkOut: "2026-11-11" }), today)).toBe(false);
    expect(isAhead(stay({ stayStatus: "checked_out" }), today)).toBe(false);
    expect(isAhead(stay({ status: "cancelled", checkOut: "2026-11-20" }), today)).toBe(false);
  });
  it("an arrival that is over stays what it is", () => {
    expect(hasArrived(stay({}), today)).toBe(true);
    expect(hasArrived(stay({ checkIn: today }), today)).toBe(false);
    expect(hasArrived(stay({ checkIn: today, stayStatus: "checked_in" }), today)).toBe(true);
  });
});

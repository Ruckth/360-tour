import type { Id } from "convex/_generated/dataModel";
import { describe, expect, it } from "vitest";
import type { HandGuest } from "@/lib/admin/in-hand/hold";
import { agreedMissing, agreedPrice, extrasOf, extraWords, forStayForm, guestsWords, handArgs, newStay, stayArgs, typedStay, type HandStay, type StayExtra } from "@/lib/admin/in-hand/stay";
import { monthMarks, MONTH_VILLAS } from "@/lib/admin/in-hand/stay-month";
import type { HandVilla } from "@/lib/admin/in-hand/villas";

/* What a stay in the hand still lacks, what Save sends of it, and what the form with every field takes over. */

const villa: HandVilla = { _id: "v1" as Id<"properties">, name: "Ocean Suite", slug: "ocean-suite", status: "active", pricePerNight: 490000, directDiscountPercent: 0, currency: "THB", maxGuests: 4 };
const place = { villaId: villa._id, from: "2026-11-12", to: "2026-11-15", asks: null };
const extra = (name: string, price: number, more: Partial<StayExtra>) => ({ _id: name, name, price, currency: "THB", chargeUnit: "per_stay", limit: { kind: "none" }, propertyScope: "all", propertyIds: [], ...more }) as unknown as StayExtra;
const extras = [extra("Breakfast", 35000, { chargeUnit: "per_guest_per_morning" }), extra("Late check-out", 90000, { limit: { kind: "per_stay", max: 1 } }), extra("Boat", 200000, { propertyScope: "selected", propertyIds: ["v2" as Id<"properties">] })];
const ids = (...names: string[]) => names as unknown as StayExtra["_id"][];
const typed: HandGuest = { kind: "new", name: " Maya Lin ", phone: "+66812345678", email: "", language: "th" };
const before: HandGuest = { kind: "before", name: "Ruth Sample", contact: { kind: "phone", last4: "7777" }, customerId: "c1" as Id<"customers">, last: null, sessions: [] };
const stay = (more: Partial<HandStay> = {}) => newStay({ guest: typed, nights: 3, ...more });

describe("what Save sends", () => {
  it("sends the nights, the villa's own price and the contact that was typed", () => {
    expect(stayArgs(stay(), place, villa, extras)).toEqual({
      propertySlug: "ocean-suite", checkIn: "2026-11-12", checkOut: "2026-11-15", guests: 2, guestName: "Maya Lin", guestPhone: "+66812345678", guestEmail: undefined, guestLocale: "th",
      confirmed: true, notifyGuest: true, expectedPrice: { total: 1470000, currency: "THB" },
    });
  });
  it("sends who was found, never a phone or email nobody typed here", () => {
    const args = stayArgs(stay({ guest: before }), place, villa, extras);
    expect(args).toMatchObject({ guestName: "Ruth Sample", guestPhone: "", found: true, customerId: "c1" });
    expect(args).not.toHaveProperty("sameGuestAs");
    const here: HandGuest = { kind: "stay", bookingId: "b1" as Id<"bookings">, name: "Lena", villaName: "Garden Villa", checkIn: "2026-11-11", checkOut: "2026-11-12", customerId: null, last: null, sessions: [] };
    expect(stayArgs(stay({ guest: here }), place, villa, extras)).toMatchObject({ found: true, sameGuestAs: "b1" });
    expect(stayArgs(stay({ guest: here }), place, villa, extras)).not.toHaveProperty("customerId");
  });
  it("holds until paid only together with not confirmed", () => {
    expect(stayArgs(stay({ held: true }), place, villa, extras)).toMatchObject({ confirmed: false, holdUntilPaid: true });
    expect(stayArgs(stay(), place, villa, extras)).not.toHaveProperty("holdUntilPaid");
  });
  it("an agreed price stands in place of the villa's, per night or for the stay, with its reason", () => {
    expect(stayArgs(stay({ agreed: { text: "4,000", per: "night" }, reason: "Long stay" }), place, villa, extras)).toMatchObject({ priceOverride: { total: 1200000, reason: "Long stay" } });
    const byAgent = stayArgs(stay({ agreed: { text: "10000", per: "stay" }, through: { through: "agent", agent: "Sun Trips" } }), place, villa, extras);
    expect(byAgent.priceOverride?.total).toBe(1000000);
    expect(byAgent.priceOverride?.reason).toContain("Sun Trips");
    expect(byAgent).not.toHaveProperty("expectedPrice");
  });
  it("counts extras for the nights and guests, no more than the villa can have", () => {
    const args = stayArgs(stay({ extras: ids("Breakfast", "Late check-out", "Boat") }), place, villa, extras);
    expect(args.extras).toEqual([{ stayAddOnId: "Breakfast", qty: 6 }, { stayAddOnId: "Late check-out", qty: 1 }]);
    expect(extrasOf(stay({ extras: ids("Breakfast") }), extras, "v1")[0]).toMatchObject({ qty: 6, price: 210000 });
  });
  it("children count as guests and are named in the note", () => {
    const family = stay({ adults: 2, children: 1, notes: "Late arrival" });
    expect(guestsWords(family)).toBe("2 adults, 1 child");
    expect(stayArgs(family, place, villa, extras)).toMatchObject({ guests: 3, notes: "2 adults, 1 child. Late arrival" });
  });
});

describe("what is still missing", () => {
  it("asks for the price first, then why", () => {
    expect(agreedMissing(stay())).toBeNull();
    expect(agreedMissing(stay({ reason: "Long stay" }))).toBe("price");
    expect(agreedMissing(stay({ agreed: { text: "abc", per: "stay" } }))).toBe("price");
    expect(agreedMissing(stay({ agreed: { text: "9000", per: "stay" } }))).toBe("reason");
    expect(agreedMissing(stay({ agreed: { text: "9000", per: "stay" }, through: { through: "agent", agent: "" } }))).toBeNull();
    expect(agreedPrice(stay({ agreed: { text: "", per: "stay" } }))).toBeNull();
  });
  it("closing loses something once anything was typed or somebody chosen, not for nights alone", () => {
    expect(typedStay(newStay({ nights: 5, adults: 3 }))).toBe(false);
    for (const more of [{ guest: typed }, { search: "May" }, { notes: "x" }, { agreed: { text: "9000", per: "stay" } }] as Partial<HandStay>[]) expect(typedStay(newStay(more))).toBe(true);
  });
});

describe("the form with every field", () => {
  it("takes over everything that was chosen or typed", () => {
    const held = stay({ extras: ids("Breakfast"), agreed: { text: "4000", per: "night" }, reason: "Long stay", held: true, notes: "Late arrival", tell: false, heardFrom: "line", through: { through: "agent", agent: "Sun Trips" } });
    expect(forStayForm(held, place, extras)).toEqual({
      propertyId: "v1", checkIn: "2026-11-12", checkOut: "2026-11-15", guestName: " Maya Lin ", guestPhone: "+66812345678", guestEmail: "", guestLocale: "th",
      heardFrom: "line", bookedThrough: "agent", agentName: "Sun Trips",
      held: { guests: 2, agreed: { text: "4000", per: "night" }, reason: "Long stay", untilPaid: true, tell: false, notes: "Late arrival", extras: [extras[0]] },
    });
  });
  it("a name that is typed and not chosen goes along, and so does a villa without free nights", () => {
    expect(forStayForm(newStay({ search: "+66 81 234 5678" }), null, extras)).toMatchObject({ guestName: "", guestPhone: "+66 81 234 5678" });
    expect(forStayForm(newStay({ search: "Maya", villaId: villa._id }), null, extras)).toMatchObject({ guestName: "Maya", propertyId: "v1" });
    // A place the bar only proposed may be replaced by a pasted booking's dates; "Paste a booking" takes no dates along at all.
    expect(forStayForm(newStay(), place, extras, { picked: false })).toMatchObject({ checkIn: place.from, checkOut: place.to, proposed: true });
    expect(forStayForm(newStay(), place, extras)).not.toHaveProperty("proposed");
    const paste = forStayForm(newStay(), place, extras, { picked: false, paste: true });
    expect(paste).toMatchObject({ paste: true });
    expect(paste).not.toHaveProperty("checkIn");
    expect(forStayForm(newStay(), place, extras, { paste: true })).toMatchObject({ paste: true, checkIn: place.from });
  });
  it("the guest who was found stands picked in the form, and extras follow the nights", () => {
    const { held } = forStayForm(stay({ guest: before, extras: ids("Breakfast", "Boat") }), place, extras);
    expect(held!.found).toEqual({ name: "Ruth Sample", customerId: "c1" });
    expect(forStayForm(stay(), place, extras).held).not.toHaveProperty("found");
    expect(handArgs(held!, { guests: 2, nights: 5, villaId: "v1" })).toEqual({ extras: [{ stayAddOnId: "Breakfast", qty: 10 }] });
    expect(handArgs(held!, { guests: 2, nights: 5, villaId: "v2" })).toEqual({ extras: [{ stayAddOnId: "Breakfast", qty: 10 }, { stayAddOnId: "Boat", qty: 1 }] });
    expect(extraWords(held!.extras, { guests: 2, nights: 5, villaId: "v2" })).toBe("Breakfast × 10, Boat");
  });
});

describe("the month", () => {
  const look = (name: string) => ({ name, about: "", total: "฿14,700", can: true });
  const names = Array.from({ length: 9 }, (_, n) => `v${n}`), villas = new Map(names.map((id) => [id, look(id)]));
  const tile = (id: string, from = "2026-11-12") => ({ villaId: id as Id<"properties">, from, to: "2026-11-15", asks: id === "v2" ? "Somchai" : null });
  it("draws a few villas, always the chosen one, and says how many more there are", () => {
    const { events, more } = monthMarks({ tiles: names.map((id) => tile(id)), held: { ...tile("v8", "2026-11-13"), title: "Maya", what: "฿9,800", stays: false }, villas }, { from: "2026-11-01", to: "2026-12-06" });
    expect([...new Set(events.map((event) => event.resourceId))]).toEqual(["v8", "v0", "v1", "v2", "v3", "v4"]);
    expect(new Set(events.map((event) => event.resourceId)).size).toBe(MONTH_VILLAS);
    expect(more).toBe(3);
    expect(events[0].title).toBe("Chosen: v8, 13 November to 15 November, 2 nights, ฿9,800");
    expect(events.find((event) => event.resourceId === "v2")!.title).toBe("v2, 12 November to 15 November, 3 nights, free, but ask Somchai first, ฿14,700");
  });
  it("leaves out what is on other weeks", () => {
    expect(monthMarks({ tiles: [tile("v1")], held: null, villas }, { from: "2026-12-01", to: "2027-01-05" })).toEqual({ events: [], more: 0 });
  });
});

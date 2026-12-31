import type { Doc, Id } from "convex/_generated/dataModel";
import { describe, expect, test } from "vitest";
import { allSame, and, bookArgs, firstName, guestName, handPrice, newBooking, placesAsk, withPeople, withPerson, withService } from "@/lib/admin/in-hand/hold";

const id = <T extends "services" | "staff" | "serviceAddOns" | "bookings">(text: string) => text as Id<T>;
const service = (name: string, fields: Partial<Doc<"services">> = {}) => ({ _id: id<"services">(name), name, durationMin: 60, bufferMin: 15, price: 1200_00, currency: "THB", staffIds: [], status: "active", category: "Massage", ...fields }) as unknown as Doc<"services">;
const addOn = (name: string, durationMin: number, price: number, serviceIds: string[]) => ({ _id: id<"serviceAddOns">(name), name, durationMin, price, serviceIds, categories: [], status: "active", sort: 1 }) as unknown as Doc<"serviceAddOns">;

const thai = service("thai", { options: [{ durationMin: 60, price: 1200_00 }, { durationMin: 90, price: 1700_00 }] });
const foot = service("foot", { durationMin: 45, price: 600_00 });
const facial = service("facial", { price: 900_00, rangedPrice: { minimum: 900_00, maximum: 1500_00 } } as Partial<Doc<"services">>);
const compress = addOn("compress", 30, 400_00, ["thai", "foot"]), scrub = addOn("scrub", 0, 300_00, ["thai"]);
const services = new Map([thai, foot, facial].map((one) => [one._id as string, one])), addOns = new Map([compress, scrub].map((one) => [one._id as string, one]));

describe("what is in the hand", () => {
  test("another massage keeps the length where it has it, and only the add-ons that go with it", () => {
    const [person] = newBooking(thai, { durationMin: 90 }).people;
    const chosen = { ...person, addOnIds: [compress._id, scrub._id] };
    expect(chosen.durationMin).toBe(90);
    expect(withService(chosen, foot, [compress, scrub])).toMatchObject({ serviceId: "foot", durationMin: 45, addOnIds: ["compress"] });
    // Back again: 45 min isn't one of its lengths, so it takes the one booked last, else the usual one.
    expect(withService({ ...chosen, durationMin: 45 }, thai, [compress, scrub], 90).durationMin).toBe(90);
    expect(withService({ ...chosen, durationMin: 45 }, thai, [compress, scrub]).durationMin).toBe(60);
  });

  test("more people start with the first one's massage and anybody; fewer leaves the last ones out; never more than four", () => {
    const first = withPerson(newBooking(thai, { durationMin: 90, staffId: id<"staff">("nok") }), 1, { addOnIds: [scrub._id] });
    const three = withPeople(first, 3);
    expect(three.people.map(({ id, durationMin, addOnIds, staffId }) => ({ id, durationMin, addOnIds, staffId }))).toEqual([
      { id: 1, durationMin: 90, addOnIds: ["scrub"], staffId: "nok" }, { id: 2, durationMin: 90, addOnIds: ["scrub"], staffId: undefined }, { id: 3, durationMin: 90, addOnIds: ["scrub"], staffId: undefined },
    ]);
    const named = withPerson(three, 2, { name: "Leo", serviceId: foot._id });
    expect(withPeople(named, 2).people[1]).toMatchObject({ id: 2, name: "Leo", serviceId: "foot" });
    expect(new Set(withPeople(withPeople(named, 2), 4).people.map((person) => person.id)).size).toBe(4);
    expect(withPeople(named, 9).people).toHaveLength(4);
    expect(withPeople(named, 0).people).toHaveLength(1);
  });

  test("one choice counts for all of them only while they have the same", () => {
    const two = withPeople(newBooking(thai), 2);
    expect(allSame(two, "serviceId", "durationMin", "addOnIds")).toBe(true);
    expect(allSame(withPerson(two, 2, { durationMin: 90 }), "serviceId")).toBe(true);
    expect(allSame(withPerson(two, 2, { durationMin: 90 }), "serviceId", "durationMin")).toBe(false);
    expect(allSame(withPerson(two, 2, { addOnIds: [scrub._id] }), "addOnIds")).toBe(false);
  });

  test("the question leaves out the wish for a therapist and a length the service doesn't have", () => {
    const two = withPerson(withPeople(newBooking(thai, { durationMin: 90, staffId: id<"staff">("nok") }), 2), 2, { serviceId: foot._id, durationMin: 45, addOnIds: [compress._id] });
    expect(placesAsk(two, services)).toEqual([{ serviceId: "thai", durationMin: 90 }, { serviceId: "foot", addOnIds: ["compress"] }]);
  });

  test("the price is that of the chosen lengths and add-ons, as a range where it is set at the visit", () => {
    const two = withPerson(withPeople(newBooking(thai, { durationMin: 90 }), 2), 2, { serviceId: foot._id, durationMin: 45, addOnIds: [compress._id] });
    expect(handPrice(two, services, addOns)).toEqual({ from: 1700_00 + 600_00 + 400_00, to: 1700_00 + 600_00 + 400_00, currency: "THB" });
    expect(handPrice(newBooking(facial), services, addOns)).toMatchObject({ from: 900_00, to: 1500_00 });
    expect(handPrice(newBooking(service("gone")), services, addOns)).toBeNull();
  });

  test("Save sends what is on screen: the place, the prices, and each person's name", () => {
    const booking = { ...withPeople(withPerson(newBooking(thai, { durationMin: 90 }), 1, { addOnIds: [compress._id, scrub._id] }), 3), guest: { kind: "new" as const, name: " Maya Lin ", phone: " +66 81 000 0000 ", email: "", language: "de" as const }, payPlan: "at_spa" as const, notes: "  Shoulder  " };
    const named = withPerson(booking, 2, { name: "Leo", serviceId: foot._id, durationMin: 45, addOnIds: [] });
    const args = bookArgs(named, { start: 1000, staffIds: [id<"staff">("nok"), id<"staff">("ploy"), id<"staff">("mali")] }, services, addOns);
    expect(args.start).toBe(1000);
    expect(args.people[0]).toEqual({
      serviceId: "thai", staffId: "nok", durationMin: 90, addOnIds: ["compress", "scrub"], expectedAddOns: { minutes: 30, price: 700_00 }, expectedPrice: 1700_00, expectedRange: null,
      guestName: "Maya Lin", guestPhone: "+66 81 000 0000", guestEmail: undefined, guestLocale: "de", payPlan: "at_spa", notes: "Shoulder",
    });
    expect(args.people[1]).toMatchObject({ serviceId: "foot", staffId: "ploy", guestName: "Leo", expectedPrice: 600_00 });
    expect(args.people[1]).not.toHaveProperty("durationMin");
    expect(args.people[1]).not.toHaveProperty("addOnIds");
    expect(args.people[2]).toMatchObject({ staffId: "mali", guestName: "Maya Lin +2" });
  });

  test("a walk-in has no name, and nobody gets one made up; a stay is linked for everybody", () => {
    const place = { start: 0, staffIds: [id<"staff">("nok"), id<"staff">("ploy")] };
    for (const guest of [null, { kind: "walkin" as const }]) {
      expect(bookArgs({ ...withPeople(newBooking(thai), 2), guest }, place, services, addOns).people.map((person) => person.guestName)).toEqual(["", ""]);
    }
    const stay = { kind: "stay" as const, bookingId: id<"bookings">("b1"), name: "Maya Lin", villaName: "Garden Villa", checkIn: "2026-11-12", checkOut: "2026-11-15" };
    expect(bookArgs({ ...withPeople(newBooking(thai), 2), guest: stay }, place, services, addOns).people.map(({ bookingId, guestName }) => ({ bookingId, guestName })))
      .toEqual([{ bookingId: "b1", guestName: "Maya Lin" }, { bookingId: "b1", guestName: "Maya Lin +1" }]);
  });

  test("names in sentences", () => {
    expect([and([]), and(["Nok"]), and(["Nok", "Ploy"]), and(["Nok", "Ploy", "Mali"])]).toEqual(["", "Nok", "Nok and Ploy", "Nok, Ploy and Mali"]);
    expect([guestName(null), guestName({ kind: "walkin" }), guestName({ kind: "new", name: " ", phone: "", email: "" })]).toEqual(["", "Walk-in", "New guest"]);
    expect(firstName("  Maya Lin")).toBe("Maya");
  });
});

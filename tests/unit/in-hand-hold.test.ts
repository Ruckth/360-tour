import type { Doc, Id } from "convex/_generated/dataModel";
import { afterEach, describe, expect, test, vi } from "vitest";
import { resortDateTime } from "convex/shared/time";
import type { IntakeField } from "convex/shared/intakeRules";
import { firstMassage, firstQuestion } from "@/components/admin/in-hand/first";
import { firstName, guestName } from "@/lib/admin/in-hand/calendar";
import { allSame, and, asLastTime, bookAgain, bookArgs, canWait, forCustomer, forForm, fromChat, fromWaiting, handPrice, massageName, newBooking, notKept, placesAsk, planFor, pressures, sessionsLeft, stayOn, unanswered, waitArgs, waitsFor, withPeople, withPerson, withService, type Intake, type StayGuest } from "@/lib/admin/in-hand/hold";

const id = <T extends "services" | "staff" | "serviceAddOns" | "bookings">(text: string) => text as Id<T>;
const service = (name: string, fields: Partial<Doc<"services">> = {}) => ({ _id: id<"services">(name), name, durationMin: 60, bufferMin: 15, price: 1200_00, currency: "THB", staffIds: [], status: "active", category: "Massage", ...fields }) as unknown as Doc<"services">;
const addOn = (name: string, durationMin: number, price: number, serviceIds: string[]) => ({ _id: id<"serviceAddOns">(name), name, durationMin, price, serviceIds, categories: [], status: "active", sort: 1 }) as unknown as Doc<"serviceAddOns">;

const thai = service("thai", { options: [{ durationMin: 60, price: 1200_00 }, { durationMin: 90, price: 1700_00 }] });
const foot = service("foot", { durationMin: 45, price: 600_00 });
const facial = service("facial", { price: 900_00, rangedPrice: { minimum: 900_00, maximum: 1500_00 } } as Partial<Doc<"services">>);
const compress = addOn("compress", 30, 400_00, ["thai", "foot"]), scrub = addOn("scrub", 0, 300_00, ["thai"]);
const services = new Map([thai, foot, facial].map((one) => [one._id as string, one])), addOns = new Map([compress, scrub].map((one) => [one._id as string, one]));

const noon = (day: string) => resortDateTime(day, "12:00");
const last = { serviceId: foot._id, service: "foot", minutes: 45, addOnIds: [compress._id, id<"serviceAddOns">("gone")], staffId: id<"staff">("nok"), therapist: "Nok", start: 0 };
const stay: StayGuest = { kind: "stay", bookingId: id<"bookings">("b1"), name: "Maya Lin", villaName: "Garden Villa", checkIn: "2026-11-12", checkOut: "2026-11-15", customerId: "c1" as StayGuest["customerId"], last, sessions: [{ serviceIds: [thai._id], minutes: [60], left: 2 }, { serviceIds: [thai._id, foot._id], minutes: null, left: 1 }] };
const question = (fields: Partial<IntakeField> & { key: string }): IntakeField => ({ label: fields.key, type: "text", purpose: "Sample", subject: "activity", stage: "booking", audience: ["desk"], visibility: "standard", required: false, ...fields });
const pressure = question({ key: "pressure", type: "choice", stage: "beforeService", choices: ["Gentle", "Firm", "Discuss on arrival"] });
const intake = (fields: IntakeField[], answers = true): Intake => ({ revision: "r1", fields, answers });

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
    expect(bookArgs({ ...withPeople(newBooking(thai), 2), guest: stay }, { ...place, start: noon("2026-11-12") }, services, addOns).people.map(({ bookingId, guestName }) => ({ bookingId, guestName })))
      .toEqual([{ bookingId: "b1", guestName: "Maya Lin" }, { bookingId: "b1", guestName: "Maya Lin +1" }]);
  });

  test("a stay is linked, and its bill offered, only on its own days", () => {
    const booking = { ...newBooking(thai), guest: stay, payPlan: "villa_bill" as const }, place = { staffIds: [id<"staff">("nok")] };
    expect(["2026-11-11", "2026-11-12", "2026-11-15", "2026-11-16"].map((day) => [stayOn(stay, day) !== undefined, planFor(booking, day)])).toEqual([[false, undefined], [true, "villa_bill"], [true, "villa_bill"], [false, undefined]]);
    expect(bookArgs(booking, { ...place, start: noon("2026-11-15") }, services, addOns).people[0]).toMatchObject({ bookingId: "b1", customerId: "c1", payPlan: "villa_bill" });
    const later = bookArgs(booking, { ...place, start: noon("2026-11-16") }, services, addOns).people[0];
    expect(later).toMatchObject({ guestName: "Maya Lin", customerId: "c1" });
    expect([later.bookingId, later.payPlan]).toEqual([undefined, undefined]);
  });

  test("a session is offered for the massage and length it is for, and used by the guest alone", () => {
    const [hour] = newBooking(thai).people;
    expect([hour, { ...hour, durationMin: 90 }, { ...hour, serviceId: foot._id }, { ...hour, serviceId: facial._id }].map((person) => sessionsLeft(stay, person))).toEqual([3, 1, 1, 0]);
    expect([null, { kind: "walkin" as const }].map((guest) => sessionsLeft(guest, hour))).toEqual([0, 0]);
    const two = { ...withPeople(newBooking(thai), 2), guest: stay, payPlan: "package" as const };
    expect(bookArgs(two, { start: noon("2026-11-12"), staffIds: [id<"staff">("nok"), id<"staff">("ploy")] }, services, addOns).people.map(({ payPlan, customerId }) => [payPlan, customerId])).toEqual([["package", "c1"], [undefined, undefined]]);
    expect(planFor(withPerson(two, 1, { serviceId: facial._id }), "2026-11-12")).toBeUndefined();
  });

  test("as last time: with what is still offered, and not when it is in the hand already", () => {
    const booking = { ...newBooking(thai), guest: stay }, team = service("foot", { ...foot, staffIds: [id<"staff">("nok")] }), offered = new Map([...services, ["foot", team]]);
    const next = asLastTime(booking, offered, [compress, scrub], () => true)!;
    expect(next).toEqual({ serviceId: "foot", durationMin: 45, addOnIds: ["compress"], staffId: "nok" });
    expect(asLastTime(booking, offered, [compress], () => false)).toMatchObject({ staffId: undefined });
    expect(asLastTime(booking, services, [compress], () => true)).toMatchObject({ staffId: undefined });
    expect(asLastTime(withPerson(booking, 1, next), offered, [compress], () => true)).toBeNull();
    expect(asLastTime(booking, new Map([["thai", thai]]), [], () => true)).toBeNull();
    expect(asLastTime(newBooking(thai), offered, [], () => true)).toBeNull();
  });

  test("the pressure is sent only where the massage asks for it and this person may say it", () => {
    expect([pressures(intake([pressure])), pressures(intake([pressure], false)), pressures(intake([])), pressures(undefined)]).toEqual([["Gentle", "Firm"], [], [], []]);
    const firm = withPerson(newBooking(thai), 1, { pressure: "Firm" }), place = { start: 0, staffIds: [id<"staff">("nok")] };
    const sent = (fields: Intake) => bookArgs(firm, place, services, addOns, new Map([["thai", fields]])).people[0].pressure;
    expect([sent(intake([pressure])), sent(intake([pressure], false)), sent(intake([]))]).toEqual(["Firm", undefined, undefined]);
  });

  test("a question that must be answered first is asked, and only answers that still apply are sent", () => {
    const party = question({ key: "party", type: "count", required: true }), chair = question({ key: "chair", condition: { key: "party", equals: 2 } }), asks = new Map([["foot", intake([party, chair, pressure])]]);
    const two = withPerson(withPeople(newBooking(thai), 2), 2, { serviceId: foot._id });
    expect(unanswered(two, asks)).toBe(1);
    expect(unanswered(two, new Map())).toBe(-1);
    const answered = withPerson(two, 2, { answers: { party: 3, chair: "low", old: "x" } });
    expect(unanswered(answered, asks)).toBe(-1);
    const [first, second] = bookArgs(answered, { start: 0, staffIds: [id<"staff">("nok"), id<"staff">("ploy")] }, services, addOns, asks).people;
    expect([first.intakeAnswers, second.intakeAnswers, second.intakeRevision]).toEqual([undefined, { party: 3 }, "r1"]);
  });

  test("names in sentences", () => {
    expect([and([]), and(["Nok"]), and(["Nok", "Ploy"]), and(["Nok", "Ploy", "Mali"])]).toEqual(["", "Nok", "Nok and Ploy", "Nok, Ploy and Mali"]);
    expect([guestName(null), guestName({ kind: "walkin" }), guestName({ kind: "new", name: " ", phone: "", email: "" })]).toEqual(["", "Walk-in", "New guest"]);
    expect(firstName("  Maya Lin")).toBe("Maya");
  });
});

describe("the therapist who was asked for", () => {
  const nok = id<"staff">("nok"), ploy = id<"staff">("ploy");
  test("is sent only for the one who asked, never for whoever the place is with", () => {
    const two = withPerson(withPeople(newBooking(thai), 2), 2, { staffId: ploy });
    expect(bookArgs(two, { start: 0, staffIds: [nok, ploy] }, services, addOns, new Map()).people.map((person) => [person.staffId, person.askedStaffId, "askedStaffId" in person])).toEqual([["nok", undefined, false], ["ploy", "ploy", true]]);
  });
  test("comes along when the same is booked again, unless they no longer do this massage; not being known is never a wish", () => {
    const before = { _id: "a1", guestName: "Maya", guestPhone: "+66", serviceId: thai._id, staffId: ploy, start: 0, end: 60 * 60_000, blockEnd: 75 * 60_000, status: "completed" } as unknown as Doc<"appointments">;
    const wish = (asked: Id<"staff"> | undefined, staffIds: Id<"staff">[]) => bookAgain({ ...before, askedStaffId: asked }, { ...thai, staffIds }).people[0].staffId;
    expect([wish(nok, [nok, ploy]), wish(nok, [ploy]), wish(undefined, [nok, ploy])]).toEqual(["nok", undefined, undefined]);
  });
});

describe("the waiting list", () => {
  const nok = id<"staff">("nok"), offered = { ...thai, staffIds: [nok] };
  const noa = { kind: "new", name: " Noa ", phone: " +66 81 000 0000 ", email: "", language: "de" } as const;
  test("needs a name, and takes nobody who joins others", () => {
    const of = (guest: Parameters<typeof canWait>[0]["guest"]) => canWait({ ...newBooking(thai), guest });
    expect([of(null), of({ kind: "walkin" }), of({ ...noa, name: " " }), of(noa), of(stay), of({ kind: "joins", name: "", lead: "Maya", ids: ["a1" as never], contact: { phone: "", email: "" }, start: 0 })]).toEqual(["name", "name", "name", "yes", "yes", "no"]);
  });
  test("keeps who, what, how many, when and with whom; a stay only on its own nights", () => {
    const booking = { ...withPeople(newBooking(thai, { durationMin: 90, staffId: nok }), 2), guest: noa, notes: " Left knee " };
    expect(waitArgs(booking, "2026-11-13", "after12")).toEqual({ guestName: "Noa", guestPhone: "+66 81 000 0000", guestLocale: "de", serviceId: "thai", durationMin: 90, people: 2, date: "2026-11-13", time: "after12", staffId: "nok", notes: "Left knee" });
    expect(waitArgs({ ...newBooking(thai), guest: stay }, "2026-11-13", "any")).toEqual({ guestName: "Maya Lin", customerId: "c1", bookingId: "b1", serviceId: "thai", durationMin: 60, people: 1, date: "2026-11-13" });
    expect(waitArgs({ ...newBooking(thai), guest: stay }, "2026-12-01", "any").bookingId).toBeUndefined();
  });
  test("says what it has no room for, and nothing when it keeps everything", () => {
    const two = withPeople(newBooking(thai), 2);
    expect([notKept(two), notKept(withPerson(two, 1, { staffId: nok, name: "Noa" }))]).toEqual(["", ""]);
    expect(notKept({ ...withPerson(withPerson(two, 1, { addOnIds: [scrub._id], pressure: "Firm" }), 2, { name: "Leo", serviceId: foot._id }), payPlan: "villa_bill" })).toBe("Not kept there: add-ons, the pressure, how it’s paid, the other names and what the others want.");
  });
  test("gives back the same booking, and stays on it until that is saved", () => {
    const row = { _id: "w1" as Id<"spaWaiting">, people: 2, minutes: 90, staffId: nok, notes: "Left knee" };
    const known = { customerId: null, last: null, sessions: [], contact: { kind: "none" }, name: "Noa", phone: "", email: "", stay: null } as unknown as Parameters<typeof fromWaiting>[1];
    const back = fromWaiting(row, { ...known, phone: "+66 81 000 0000", language: "de" }, offered);
    expect(back).toMatchObject({ waitingId: "w1", notes: "Left knee", guest: { kind: "again", name: "Noa", contact: { phone: "+66 81 000 0000", language: "de" } }, people: [{ serviceId: "thai", durationMin: 90, staffId: "nok" }, { durationMin: 90, staffId: undefined }] });
    expect(bookArgs(back, { start: 0, staffIds: [nok, id<"staff">("ploy")] }, services, addOns, new Map())).toMatchObject({ waitingId: "w1", people: [{ guestName: "Noa", guestPhone: "+66 81 000 0000", askedStaffId: "nok" }, { guestName: "Noa +1" }] });
    expect(forForm(back, new Map()).waitingId).toBe("w1");
    // Whoever no longer does this massage isn't asked for, and a phone that may not be seen isn't there to be sent.
    expect(fromWaiting(row, known, thai).people[0].staffId).toBeUndefined();
    expect(fromWaiting(row, known, offered).guest).toMatchObject({ kind: "new", name: "Noa", phone: "" });
    expect(fromWaiting(row, { ...known, stay: { bookingId: stay.bookingId, villaName: "Garden Villa", checkIn: "2026-11-12", checkOut: "2026-11-15" } }, offered).guest).toMatchObject({ kind: "stay", bookingId: "b1" });
  });
  test("in words", () => {
    expect([waitsFor("2026-11-13"), waitsFor("2026-11-13", "after12")]).toEqual(["Fri 13 Nov", "Fri 13 Nov, after 12:00"]);
    expect([massageName(thai, 90), massageName(foot, 45), massageName(undefined, 45)]).toEqual(["thai 90 min", "foot", ""]);
  });
});

describe("the places asked for while the bar's code is on its way", () => {
  afterEach(() => { vi.unstubAllGlobals(); vi.useRealTimers(); });
  const nok = id<"staff">("nok"), rub = service("rub", { staffIds: [nok] });
  const remembered = (service: string, lengths: Record<string, number>) => vi.stubGlobal("window", { localStorage: { getItem: (key: string) => key.includes("Durations") ? JSON.stringify(lengths) : service } });

  test("are the ones the bar asks for first, word for word, so they are asked once", () => {
    vi.useFakeTimers({ now: noon("2026-11-12") });
    for (const [last, lengths, staffId, expected] of [
      ["", {}, undefined, { serviceId: "thai", durationMin: 60 }], ["thai", { thai: 90 }, undefined, { serviceId: "thai", durationMin: 90 }],
      ["foot", {}, undefined, { serviceId: "foot" }], ["thai", {}, nok, { serviceId: "rub" }],
    ] as const) {
      remembered(last, lengths);
      const offered = [thai, foot, rub], { service, durationMin } = firstMassage(offered, staffId);
      const asked = firstQuestion(offered, { date: "2026-11-14", wanted: { start: noon("2026-11-14"), staffId } });
      expect(asked).toEqual({ people: [expected], dates: ["2026-11-14"] });
      expect(JSON.stringify(asked.people)).toBe(JSON.stringify(placesAsk(newBooking(service, { durationMin }), new Map(offered.map((one) => [one._id as string, one])))));
    }
  });
  test("are never of a day that is over", () => {
    vi.useFakeTimers({ now: noon("2026-11-12") });
    expect(firstQuestion([foot], { date: "2026-11-10" }).dates).toEqual(["2026-11-12"]);
  });
});

describe("what the form with every field takes over", () => {
  const massage = { serviceId: thai._id, durationMin: 60, addOnIds: [] }, intakes = new Map([["thai", intake([pressure])]]);
  const withGuest = (guest: Parameters<typeof forForm>[0]["guest"], more: Partial<Parameters<typeof forForm>[0]> = {}) => forForm({ ...newBooking(thai), guest, ...more }, intakes);
  test("a guest who was found: who they are, never a phone nobody typed", () => {
    expect(withGuest(stay, { notes: "Left knee", payPlan: "villa_bill" })).toMatchObject({ massage, name: "Maya Lin", contact: { phone: "", email: "" }, found: true, customerId: "c1", stay: { bookingId: "b1" }, sessions: stay.sessions, notes: "Left knee", payPlan: "villa_bill" });
    expect(withGuest({ kind: "before", name: "Ruth", customerId: null, last: null, sessions: [], contact: { kind: "none" } })).toMatchObject({ name: "Ruth", found: true, customerId: undefined });
  });
  test("what was typed, also when it was only searched for", () => {
    expect(withGuest({ kind: "new", name: " Noa ", phone: "+66", email: "", language: "de" })).toMatchObject({ name: "Noa", contact: { phone: "+66", language: "de" }, found: false });
    expect([withGuest(null, { search: " Noa B " }), withGuest(null, { search: "+66 81 000 0000" }), withGuest(null, { search: "n@example.com" }), withGuest(null), withGuest({ kind: "walkin" }, { search: "Noa" })].map(({ name, contact }) => [name, contact.phone, contact.email])).toEqual([
      ["Noa B", "", ""], ["", "+66 81 000 0000", ""], ["", "", "n@example.com"], ["", "", ""], ["", "", ""],
    ]);
  });
  test("of a booking that is there: its contact, its stay, and what it is instead of", () => {
    const contact = { phone: "+66", email: "m@example.com" }, of = { bookingId: stay.bookingId, villaName: "Garden Villa", checkIn: "2026-11-12", checkOut: "2026-11-15" };
    expect(withGuest({ kind: "again", name: "Maya", contact, stay: of, again: "a1" as never })).toMatchObject({ name: "Maya", contact, stay: of, again: "a1", found: false });
    expect(withGuest({ kind: "joins", name: "", lead: "Maya", ids: ["a1" as never], contact, start: 0 })).toMatchObject({ name: "Maya +1", contact, found: false, again: undefined });
  });
  test("a pressure only where the massage asks for it", () => {
    const people = [{ ...newBooking(thai).people[0], pressure: "Firm" }];
    expect(withGuest(null, { people }).massage.pressure).toBe("Firm");
    expect(forForm({ ...newBooking(thai), people }, new Map([["thai", intake([pressure], false)]])).massage.pressure).toBeUndefined();
  });
});

describe("agreed in a chat", () => {
  const chat = "chat1" as Id<"conversations">, guest = { name: "Maya Lin", phone: "+66810000021", email: "", language: "de" as const };
  test("that massage for as many people, for whom the chat is with; Save says which chat", () => {
    const booking = fromChat({ durationMin: 90, people: 2, chat, guest }, thai);
    expect(booking).toMatchObject({ guest: { kind: "new", ...guest }, people: [{ serviceId: "thai", durationMin: 90 }, { serviceId: "thai", durationMin: 90 }], chat });
    const place = { start: noon("2026-11-12"), staffIds: [id<"staff">("nok"), id<"staff">("dao")] };
    expect(bookArgs(booking, place, services, addOns)).toMatchObject({ chatSessionId: chat, people: [{ guestName: "Maya Lin", guestPhone: "+66810000021" }, {}] });
    expect(bookArgs({ ...booking, chat: undefined }, place, services, addOns)).not.toHaveProperty("chatSessionId");
    // The full form, opened from the bar, keeps it too.
    expect(forForm(booking, new Map())).toMatchObject({ chat, name: "Maya Lin" });
  });
  test("a chat that says nothing of them, and a length that isn't on sale any more", () => {
    expect(fromChat({ durationMin: 90, people: 1, chat, guest: null }, thai).guest).toBeNull();
    expect(fromChat({ durationMin: 90, people: 1, chat, guest: { name: "", phone: "", email: "" } }, thai).guest).toBeNull();
    expect(fromChat({ durationMin: 75, people: 9, chat, guest: null }, thai).people.map((person) => person.durationMin)).toEqual([60, 60, 60, 60]);
  });
});

test("opened from a customer's page: their last massage at its length, and the rest of it in one press", () => {
  const anna = { name: "Anna Sample", contact: { kind: "phone" as const, last4: "0041" }, customerId: "c1" as StayGuest["customerId"], last: { ...last, serviceId: thai._id, minutes: 90, addOnIds: [] }, sessions: [] };
  const booking = forCustomer(anna, [foot, thai], foot);
  expect(booking).toMatchObject({ guest: { kind: "before", name: "Anna Sample", customerId: "c1" }, people: [{ serviceId: "thai", durationMin: 90, staffId: undefined }] });
  expect(asLastTime(booking, new Map([[thai._id as string, { ...thai, staffIds: [id<"staff">("nok")] }]]), [], () => true)).toMatchObject({ staffId: "nok" });
  // Never here, or that massage is no longer on sale: the usual one.
  expect(forCustomer({ ...anna, last: null }, [foot, thai], foot).people[0].serviceId).toBe("foot");
  expect(forCustomer(anna, [foot], foot).people[0]).toMatchObject({ serviceId: "foot", durationMin: 45 });
});

import type { TestConvex } from "convex-test";
import type { FunctionArgs, FunctionReference, FunctionReturnType } from "convex/server";
import { api } from "convex/_generated/api";
import type { Id } from "convex/_generated/dataModel";
import type { MutationCtx } from "convex/_generated/server";
import { insertBranch, PRIMARY_BRANCH } from "../../convex/branches/model";
import { resolveCommerceSettings } from "../../convex/commerce/validators";
import { seedProperties } from "../../convex/maintenance/seeds/properties";
import { resortTodayIso } from "../../convex/shared/time";
import type schema from "../../convex/schema";
import { jobIsOpen, type StockClock } from "./stock-clock";
import { VISIT_NOW, VISIT_PEOPLE, type VisitGrant, type VisitPerson, type VisitScenario } from "./visit-people";

export const visitIdentity = (person: VisitPerson) => ({
  email: VISIT_PEOPLE[person].email, emailVerified: true, tokenIdentifier: `https://test.clerk.dev|${VISIT_PEOPLE[person].email}`,
});

type Test = TestConvex<typeof schema>;
const baht = (amount: number) => Math.round(amount * 100);
const HOURS = Array.from({ length: 7 }, (_, weekday) => ({ weekday, start: "08:00", end: "20:00" }));

/**
 * Fills an empty database with the invented customers, through the app's own mutations wherever one exists,
 * moving `clock` from January 2026 to VISIT_NOW.
 */
export async function seedVisit(t: Test, clock: StockClock, scenario: VisitScenario) {
  const at = (day: string, time: string) => { clock.now = Date.parse(`${day}T${time}:00+07:00`); };
  let keys = 0;
  const key = () => `visit-seed-${++keys}`;
  const uuid = () => `00000000-0000-4000-8000-${String(++keys).padStart(12, "0")}`;
  const owner = () => t.withIdentity(visitIdentity("owner"));
  const run = <Ref extends FunctionReference<"mutation">>(ref: Ref, args: FunctionArgs<Ref>) =>
    owner().mutation(ref as FunctionReference<"mutation">, args) as Promise<FunctionReturnType<Ref>>;
  const read = <Ref extends FunctionReference<"query">>(ref: Ref, args: FunctionArgs<Ref>) =>
    owner().query(ref as FunctionReference<"query">, args) as Promise<FunctionReturnType<Ref>>;
  async function settle() {
    do {
      await new Promise((resolve) => { setTimeout(resolve, 0); });
      await t.finishInProgressScheduledFunctions();
    } while ((await t.run((ctx) => ctx.db.system.query("_scheduled_functions").collect())).some(jobIsOpen));
  }

  at("2026-01-02", "09:00");
  const { branchId, villas } = await t.run(seedShop);

  // Therapists and services, as the owner sets them up.
  const therapists = {} as Record<"Ploy" | "Mali" | "Dr. Krit", Id<"staff">>;
  for (const [name, role, color] of [["Ploy", "Nurse", "#0f766e"], ["Mali", "Massage therapist", "#a21caf"], ["Dr. Krit", "Doctor", "#1d4ed8"]] as const) {
    therapists[name] = await run(api.services.commands.createStaff.createStaff, { name, role, color, workingHours: HOURS, breaks: [] });
  }
  const service = (slug: string, name: string, category: string, price: number, durationMin: number, staffIds: Id<"staff">[]) =>
    run(api.services.commands.createService.createService, {
      slug, name, category, description: name, price: baht(price), durationMin, bufferMin: 0, currency: "THB", staffIds,
    });
  const services = {
    health: await service("full-health-check", "Full health check", "Health", 6900, 60, [therapists.Ploy, therapists["Dr. Krit"]]),
    thai: await service("thai-massage", "Thai massage", "Spa", 1500, 60, [therapists.Mali]),
    aroma: await service("aromatherapy", "Aromatherapy", "Spa", 2400, 90, [therapists.Mali]),
  };
  // The massage questions are off until the owner switches them on: pressure before Thai massage, scent before aromatherapy.
  for (const serviceId of [services.thai, services.aroma]) {
    const profile = (await read(api.settings.intakeProfiles.getServiceProfile, { serviceId }))!;
    await run(api.settings.intakeProfiles.publishServiceProfile, {
      serviceId, expectedRevision: profile.revision, preferences: profile.preset, placements: profile.placements,
    });
  }
  for (const person of Object.keys(VISIT_PEOPLE) as VisitPerson[]) {
    const grant: VisitGrant = VISIT_PEOPLE[person];
    if (grant.performs) await run(api.services.intake.setFulfillmentAccount, { staffId: therapists[grant.performs], email: grant.email });
  }
  // Guest registration is on for the three villas, with the app's own default questions.
  for (const propertyId of Object.values(villas)) {
    const profile = await read(api.settings.intakeProfiles.getPropertyProfile, { propertyId });
    await run(api.settings.intakeProfiles.publishPropertyProfile, {
      propertyId, expectedRevision: profile!.revision, preferences: {},
      policy: { enabled: true, retentionDays: 365, notice: "We keep these details for the guest register.", scanner: { enabled: false, documents: [] } },
    });
  }

  // Customers. Care notes are what today's app has for warnings: the free notes on the profile.
  const customer = (name: string, phone: string, email: string | undefined, notes: string | undefined) =>
    run(api.pos.customers.createCustomer, { name, phone, ...(email ? { email } : {}), ...(notes ? { notes } : {}) });
  const people = {
    somchai: await customer("Somchai Wattana", "+66 81 000 0937", "somchai@example.com", "Takes blood thinners: check before the blood test. Likes morning visits."),
    nicha: await customer("Nicha Sutham", "+66 81 000 4821", "nicha@example.com", "Nut allergy: coconut oil only. Vegan."),
    anna: await customer("Anna Keller", "+66 81 000 5510", "anna@example.com", "Gentle pressure only, no hot stones until the next check (Dr. Krit, 2 Dec)."),
    james: await customer("James Porter", "+66 81 000 7702", "james@example.com", "Firm pillow. Late breakfast."),
    lin: await customer("Lin Zhao", "+66 81 000 2286", undefined, "Runs in the morning."),
    priya: await customer("Priya Nair", "+66 81 000 6043", "priya@example.com", "Evening visits."),
    tom: await customer("Tom Becker", "+66 81 000 3190", "tom@example.com", "Travels with a baby."),
    suda: await customer("Suda Chaiyo", "+66 81 000 8817", undefined, "Pregnant (told us on 9 January). Quiet room."),
  };
  type Who = keyof typeof people;
  const contact = async (who: Who) => {
    const row = (await t.run((ctx) => ctx.db.get(people[who])))!;
    return { guestName: row.name, guestPhone: row.phone ?? "", ...(row.email ? { guestEmail: row.email } : {}) };
  };

  /** Books a visit the day before at the desk and names the customer who attends. */
  async function book(day: string, time: string, serviceId: Id<"services">, staffId: Id<"staff">, who: Who | { guestName: string; guestPhone: string }) {
    const guest = typeof who === "string" ? await contact(who) : who;
    // As the New appointment dialog does, so the service's questions come with the visit.
    const questions = await read(api.services.intake.bookingFields, { serviceId });
    const { appointmentId } = await run(api.services.commands.createAppointment.createAppointment, {
      serviceId, staffId, start: Date.parse(`${day}T${time}:00+07:00`), ...guest,
      ...(questions?.fields.length ? { intakeRevision: questions.revision, intakeAnswers: {} } : {}),
    });
    if (typeof who === "string") {
      await run(api.services.commands.setAppointmentAttendee.setAppointmentAttendee, {
        appointmentId, customerId: people[who], expectedRevision: await revisionOf(appointmentId), reason: "Seen at the desk",
      });
    }
    return appointmentId;
  }
  const revisionOf = async (appointmentId: Id<"appointments">) => (await t.run((ctx) => ctx.db.get(appointmentId)))!.revision ?? 0;
  const setStatus = async (appointmentId: Id<"appointments">, status: "arrived" | "in_service" | "completed") =>
    run(api.services.commands.updateAppointmentStatus.updateAppointmentStatus, { appointmentId, status });
  /** Today's questions of the service, answered as the therapist answers them. */
  async function answer(appointmentId: Id<"appointments">, answers: Record<string, string>) {
    const details = await read(api.services.intake.appointmentDetails, { appointmentId });
    if (!details) throw new Error("This service asks no questions");
    await run(api.services.intake.saveBeforeServiceAnswers, {
      appointmentId, expectedRevision: details.revision, ...(details.appointmentRevision === undefined ? {} : { expectedAppointmentRevision: details.appointmentRevision }), answers,
    });
  }
  async function note(appointmentId: Id<"appointments">, notes: string) {
    const row = (await t.run((ctx) => ctx.db.get(appointmentId)))!;
    await run(api.services.commands.updateAppointmentDetails.updateAppointmentDetails, {
      appointmentId, expectedRevision: row.revision ?? 0, guestName: row.guestName, guestPhone: row.guestPhone,
      ...(row.guestEmail ? { guestEmail: row.guestEmail } : {}), notes,
    });
  }
  /** Takes the whole bill of an order by card, as the till does. */
  async function pay(orderId: Id<"orders">, who: Who) {
    const view = (await read(api.pos.orders.getOrder, { orderId }))!;
    const row = (await t.run((ctx) => ctx.db.get(people[who])))!;
    await run(api.pos.commands.settleOrder.settleOrder, {
      orderId, idempotencyKey: key(), expectedDue: view.order.due, expectedRevision: view.order.revision,
      expectedCustomerRevision: row.revision ?? 0, tenders: [{ method: "card", amount: view.order.due }], notifyGuest: false,
    });
  }
  async function payVisit(appointmentId: Id<"appointments">, who: Who) {
    const { orderId } = await run(api.pos.commands.openOrderForLink.openOrderForLink, { appointmentId });
    await run(api.pos.commands.linkCustomer.linkCustomer, { orderId, customerId: people[who] });
    await pay(orderId, who);
  }
  /** A finished, paid visit of the past, with what staff wrote down. */
  async function pastVisit(day: string, who: Who, serviceId: Id<"services">, staffId: Id<"staff">, text: string, answers?: Record<string, string>) {
    at(day, "08:30");
    const appointmentId = await book(day, "10:00", serviceId, staffId, who);
    if (answers) await answer(appointmentId, answers);
    at(day, "10:00");
    await setStatus(appointmentId, "arrived");
    await setStatus(appointmentId, "in_service");
    at(day, "11:45");
    await setStatus(appointmentId, "completed");
    await note(appointmentId, text);
    await payVisit(appointmentId, who);
    await settle();
  }

  let stays = 100;
  /** A confirmed stay of a customer, entered at the desk and linked to their profile. */
  async function stay(who: Who, propertySlug: string, checkIn: string, checkOut: string, total: number, guests: number) {
    const bookingId = await run(api.bookings.commands.createBooking.createBooking, {
      propertySlug, ...(await contact(who)), checkIn, checkOut, guests, confirmed: true, notifyGuest: false,
      priceOverride: { total: baht(total), reason: "Agreed rate" }, idempotencyKey: uuid(),
    });
    // The in-memory database's ids all end alike, so give each stay its own code.
    await t.run((ctx) => ctx.db.patch(bookingId, { confirmationCode: `CONF-2026-${String(++stays).padStart(4, "0")}` }));
    const link = await t.run((ctx) => ctx.db.get(bookingId));
    if (link!.customerId !== people[who]) {
      await run(api.bookings.guestLinks.linkGuestCustomer, {
        bookingId, customerId: people[who],
        expected: { customerId: link!.customerId ?? null, source: link!.customerLink?.source ?? null, review: Boolean(link!.customerLinkReview) },
      });
    }
    return bookingId;
  }
  async function payStay(bookingId: Id<"bookings">, who: Who) {
    const { orderId } = await run(api.pos.commands.openOrderForLink.openOrderForLink, { bookingId });
    await run(api.pos.commands.linkCustomer.linkCustomer, { orderId, customerId: people[who] });
    await pay(orderId, who);
    await settle();
  }
  /** A guest of the stay registered at the desk; the register keeps its own retention. */
  async function register(bookingId: Id<"bookings">, propertyId: Id<"properties">, answers: Record<string, string>) {
    const target = { bookingId, propertyId };
    const occupantId = await run(api.bookings.occupantRegistration.addGuest, { ...target, requestId: uuid() });
    const form = await run(api.bookings.occupantRegistration.openForEdit, { ...target, occupantId });
    await run(api.bookings.occupantRegistration.confirmRegistration, {
      ...target, occupantId, expectedRevision: form.revision, profileRevision: form.profileRevision, requestId: uuid(), answers,
    });
  }

  const { Ploy, Mali } = therapists;
  await pastVisit("2026-01-09", "suda", services.aroma, Mali, "Side-lying only. Very relaxed.", { scent: "Lemongrass" });
  at("2026-02-02", "14:00");
  const jamesBefore = await stay("james", "garden-suite", "2026-02-02", "2026-02-04", 18400, 1);
  await register(jamesBefore, villas["garden-suite"], { legalName: "James Porter", documentType: "passport", documentNumber: "X0000001", nationality: "British" });
  await payStay(jamesBefore, "james");
  await pastVisit("2026-03-12", "somchai", services.health, Ploy, "Weight 84.2 kg, blood pressure 142/92. Fasting glucose 112, LDL 151.");
  await pastVisit("2026-06-10", "somchai", services.health, Ploy, "Weight 82.6 kg, blood pressure 138/88. Walking more.");
  await pastVisit("2026-06-16", "priya", services.health, Ploy, "All good. Keep swimming twice a week.");
  await pastVisit("2026-07-03", "anna", services.aroma, Mali, "Likes lemongrass.", { scent: "Lemongrass" });
  await pastVisit("2026-08-18", "nicha", services.thai, Mali, "Right knee sore from an old injury. Skipped it.", { pressure: "Medium" });
  await pastVisit("2026-09-14", "somchai", services.health, Ploy, "Weight 80.9 kg, blood pressure 134/86. Walk 30 minutes a day. Less fried food.");
  await pastVisit("2026-10-02", "nicha", services.aroma, Mali, "Fell asleep. Keep talk low.", { scent: "Discuss on arrival" });
  await pastVisit("2026-11-09", "lin", services.thai, Mali, "Asked for firm pressure on legs.", { pressure: "Firm" });
  await pastVisit("2026-11-14", "nicha", services.thai, Mali, "Left shoulder tight. Liked slow stretching.", { pressure: "Medium" });
  at("2026-11-14", "13:00");
  const tom = await stay("tom", "pool-villa", "2026-11-14", "2026-11-18", 56000, 3);
  await register(tom, villas["pool-villa"], { legalName: "Tom Becker", documentType: "passport", documentNumber: "X0000002", nationality: "German" });
  await payStay(tom, "tom");
  // A late checkout and the airport car are still unpaid.
  at("2026-11-18", "13:00");
  const tomBill = await run(api.pos.commands.addItem.addItem, { customerId: people.tom, item: { kind: "extra", name: "Late checkout and airport car", price: baht(2800) } });
  if (!tomBill.orderId) throw new Error("No open bill");
  await pastVisit("2026-11-20", "anna", services.aroma, Mali, "Neck and shoulders tight from desk work. Gentle pressure.", { scent: "Lemongrass" });
  await pastVisit("2026-11-28", "lin", services.thai, Mali, "Tight calves from running.", { pressure: "Firm" });
  await pastVisit("2026-12-02", "anna", services.health, Ploy, "Blood pressure 148/94. Gentle pressure and no hot stones until the next check.");
  at("2026-11-06", "14:00");
  const nichaStay = await stay("nicha", "garden-suite", "2026-11-06", "2026-11-10", 38000, 2);
  await register(nichaStay, villas["garden-suite"], { legalName: "Nicha Sutham", documentType: "thaiId", documentNumber: "0000000000001", nationality: "Thai" });
  await payStay(nichaStay, "nicha");

  at("2026-12-20", "14:00");
  const annaStay = await stay("anna", "garden-suite", "2026-12-20", "2026-12-27", 64400, 1);
  await register(annaStay, villas["garden-suite"], { legalName: "Anna Keller", documentType: "passport", documentNumber: "X0000003", nationality: "German" });
  await payStay(annaStay, "anna");

  // James arrives today. The deposit of 5 December is already in; 29,400 is left to collect.
  at("2026-12-05", "11:00");
  const jamesStay = await stay("james", "pool-villa", "2026-12-23", "2026-12-26", 42000, 2);
  await t.run(async (ctx) => {
    await ctx.db.insert("bookingPayments", {
      bookingId: jamesStay, origin: "manual", method: "transfer", amount: baht(12600), currency: "THB",
      effectiveAt: clock.now, recordedAt: clock.now, recordedBy: VISIT_PEOPLE.owner.email, idempotencyKey: uuid(), status: "recorded", refunded: 0,
    });
    await ctx.db.patch(jamesStay, { amountPaid: baht(12600) });
  });

  if (scenario === "day") {
    at("2026-12-22", "16:00");
    const somchai = await book("2026-12-23", "09:00", services.health, Ploy, "somchai");
    const nicha = await book("2026-12-23", "10:00", services.thai, Mali, "nicha");
    await book("2026-12-23", "11:30", services.aroma, Mali, "anna");
    await book("2026-12-23", "14:00", services.thai, Mali, { guestName: "Walk-in guest", guestPhone: "" });
    // The health check is under way; Nicha has arrived and waits for their massage.
    at("2026-12-23", "08:55");
    await setStatus(somchai, "arrived");
    at("2026-12-23", "09:04");
    await setStatus(somchai, "in_service");
    await note(somchai, "Questions done 09:04, vital signs 09:11: 131/84, pulse 72, 36.6 °C. Fasting since before 22:00.");
    at("2026-12-23", "09:22");
    await setStatus(nicha, "arrived");
    // James's car from the airport is an appointment of their stay, free with a direct booking.
    at("2026-12-22", "16:30");
    const ride = await service("airport-transfer", "Airport transfer", "Arrival", 1500, 60, [therapists.Ploy]);
    const car = await book("2026-12-23", "12:45", ride, Ploy, "james");
    await t.run((ctx) => ctx.db.patch(car, { bookingId: jamesStay, price: 0, paymentStatus: "paid" }));
    at("2026-12-23", "09:22");
  }

  // What the therapist wrote on the visit page at Nicha's last massages (part G2): maps and notes.
  await t.run(async (ctx) => {
    const spot = (side: "back" | "front", zone: string, mark: "focus" | "avoid") => ({ side, zone, mark });
    await careRecord(ctx, people.nicha, "2026-08-18", [spot("front", "knee-R", "avoid")], "Right knee sore from an old injury. Skipped it.", []);
    await careRecord(ctx, people.nicha, "2026-10-02", [spot("front", "knee-R", "avoid")], "", ["Keep talk low"]);
    await careRecord(ctx, people.nicha, "2026-11-14", [spot("back", "low", "focus"), spot("back", "sho-L", "focus"), spot("front", "knee-R", "avoid")], "", ["Left shoulder tight", "Liked slow stretching"]);
  });

  // From here the till takes payments as it does in production, through payment attempts.
  await t.run(async (ctx) => {
    await ctx.db.insert("commerceSettings", {
      key: "default", ...resolveCommerceSettings(null), paymentsMode: "attempts",
      cutover: { pausedAt: clock.now, activatedAt: clock.now, actor: "system:seed", revision: 0 },
    });
  });
  await settle();
  clock.now = VISIT_NOW;
  return { branchId, otherBranchId: branchId, customers: people };
}

/*
 * The visit page has real warnings, so these move out of the free note. The seed itself keeps today's app, where
 * the free note is all there is.
 */
const VISIT_WARNINGS = [
  { name: "Somchai Wattana", text: "Takes blood thinners: check before the blood test", note: "Likes morning visits." },
  { name: "Nicha Sutham", text: "Nut allergy: coconut oil only", note: "Vegan." },
  { name: "Anna Keller", text: "Gentle pressure only", note: "No hot stones until the next check (Dr. Krit, 2 Dec)." },
];

/** Each person's list from visit-people.ts, written after the seed so it changes nothing of the history. */
export async function giveVisitLists(t: Test) {
  await t.run(async (ctx) => {
    for (const person of Object.keys(VISIT_PEOPLE) as VisitPerson[]) {
      const grant: VisitGrant = VISIT_PEOPLE[person];
      if (!grant.access) continue;
      const row = (await ctx.db.query("staffGrants").withIndex("by_email", (q) => q.eq("email", grant.email)).unique())!;
      await ctx.db.patch(row._id, { customerAccess: [...grant.access], ...(grant.access.includes("money") ? {} : { role: "cashier" }) });
    }
    const customers = await ctx.db.query("customers").take(200);
    const at = Date.now();
    for (const { name, text, note } of VISIT_WARNINGS) {
      const customer = customers.find((row) => row.name === name);
      if (!customer) continue;
      await ctx.db.patch(customer._id, { notes: note });
      await ctx.db.insert("customerWarnings", {
        customerId: customer._id, text, sensitivity: "care", source: { kind: "manual" }, from: resortTodayIso(at),
        open: true, operationKey: `seed:warning:${customer._id}`, by: VISIT_PEOPLE.nurse.email, at, revision: 1,
      });
    }
  });
}

/** One past visit's record, body map and note, as saving them that day would have left them. */
async function careRecord(
  ctx: MutationCtx, customerId: Id<"customers">, date: string,
  spots: { side: "back" | "front"; zone: string; mark: "focus" | "avoid" }[], text: string, quick: string[],
) {
  const start = Date.parse(`${date}T10:00:00+07:00`), by = VISIT_PEOPLE.therapist.email;
  const appointment = (await ctx.db.query("appointments").withIndex("by_attendeeId_and_start", (q) => q.eq("attendeeId", customerId).eq("start", start)).first())!;
  const visitId = await ctx.db.insert("visits", {
    appointmentId: appointment._id, serviceId: appointment.serviceId, date, customerId, activityKey: "massage", activityRevision: 0,
    forms: [], steps: [], revision: 1, createdAt: start, createdBy: by, updatedAt: start,
  });
  const row = { customerId, visitId, date, operationKey: `seed:${date}`, revision: 1, by, at: start };
  await ctx.db.insert("bodyMaps", { ...row, spots, pressure: "medium" });
  await ctx.db.insert("careNotes", { ...row, text, quick });
}

async function seedShop(ctx: MutationCtx) {
  const branchId = await insertBranch(ctx, { ...PRIMARY_BRANCH }, "system:seed");
  const seeded = await seedProperties(ctx);
  const villas = { "pool-villa": seeded["pool-villa"], "garden-suite": seeded["garden-suite"], penthouse: seeded.penthouse };
  const now = Date.now();
  for (const person of Object.keys(VISIT_PEOPLE) as VisitPerson[]) {
    const grant: VisitGrant = VISIT_PEOPLE[person];
    await ctx.db.insert("staffGrants", {
      role: grant.role, branchIds: grant.role === "owner" ? [] : [branchId], email: grant.email, displayName: grant.name,
      tokenIdentifier: visitIdentity(person).tokenIdentifier, revision: 1, createdAt: now, updatedAt: now, updatedByEmail: "system:seed",
      ...(grant.registersGuests ? { registrationPropertyIds: Object.values(villas) } : {}),
    });
  }
  return { branchId, villas };
}

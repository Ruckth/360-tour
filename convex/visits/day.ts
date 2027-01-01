import { v, type Infer } from 'convex/values';
import type { Id } from '../_generated/dataModel';
import type { MutationCtx } from '../_generated/server';
import { appendRecordHistory } from '../audit/model';
import { customerMutation, customerQuery, worksAtResort } from '../auth/model';
import { staffLinkGuest } from '../bookings/model';
import { cleanCustomer, createCustomerRecord, customerIdSet, exactCustomer, updateCustomerRecord } from '../pos/model';
import {
  assertFresh, cancelAppointmentRecord, createDeskAppointment, linkAppointmentCustomer, moveAppointment, serviceOptions,
} from '../services/model';
import { resolveAppointmentIntake } from '../settings/model';
import { customerPermission } from '../shared/customerPermissions';
import { HEALTH_CONSENT_VERSION } from '../shared/healthConsent';
import { intakeAnswersValidator, intakeFieldValidator } from '../shared/intakeRules';
import { messageLanguage } from '../shared/guestProfileOptions';
import { identityPhone, maskContact } from '../shared/phone';
import { refuse } from '../shared/refuse';
import { appointmentAddOnsMinutes } from '../shared/serviceAddOns';
import { resortDayRange } from '../shared/time';
import { parseVisitKey, visitKey } from '../shared/visitKey';
import { afterRelink, relinkState, requireCustomerSubject, toldRule } from './model';
import { consentStanding } from './private/gate';
import { findLinkTarget, profilesByContact, wholeContact } from './private/customerSubject';
import { requireVisitSubject } from './private/visits';
import { type LinkedRule } from './private/relink';
import { bookableServices, comingAppointments, extrasStillSold, freeStarts, lastAppointment, planMonths } from './private/dayBooking';
import { DAY_LIMIT, DAY_MAX, dayReader, lateAppointments, nextEntry, seesToday, todaysAppointments, todaysStays, type DayRow } from './private/dayRows';
import { countGuess, guessWait } from './private/guessLimit';
import { stopLinks } from './private/health';
import { language, maskedContact } from './validators';

/** Today's list, the next customer, contact and booking again. Part H owns this file. */

const row = v.object({
  /** The visit's address (shared/visitKey). */
  visit: v.string(), kind: v.union(v.literal('appointment'), v.literal('stay')), revision: v.number(),
  customerId: v.union(v.null(), v.id('customers')), name: v.string(),
  group: v.union(v.literal('inProgress'), v.literal('here'), v.literal('coming'), v.literal('finished')),
  activityKey: v.string(), activityName: v.string(), what: v.string(), start: v.union(v.null(), v.number()), withName: v.union(v.null(), v.string()), place: v.union(v.null(), v.string()),
  step: v.union(v.null(), v.object({ id: v.string(), label: v.string(), need: customerPermission })), stepsDone: v.number(), stepsCount: v.number(),
  myTurn: v.boolean(),
  /** Booked with the staff member this login is linked to. */
  yours: v.boolean(),
  /** Absent without `care`. */
  warnings: v.optional(v.number()),
  /** Absent without `money`. */
  toPay: v.optional(v.boolean()),
  /** An online stay nobody paid: typed name, no customer, and nothing to link. */
  unconfirmed: v.optional(v.boolean()),
});

const listResult = v.object({
  date: v.string(), dayEndsAt: v.number(), rows: v.array(row),
  /** The rows answered; with `more`, there are others past them ("200+"). */
  count: v.number(), more: v.boolean(),
});
/**
 * Today's visits at the person's branch. Appointments and stays are asked apart, because each has its own
 * index. `limit` grows as the screen asks for more, so no row is skipped or repeated between two reads.
 */
export const list = customerQuery({
  permission: 'any',
  args: { source: v.union(v.literal('appointments'), v.literal('stays')), limit: v.number() },
  returns: listResult,
  handler: async (ctx, args): Promise<Infer<typeof listResult>> => {
    const actor = ctx.customerStaff;
    // eslint-disable-next-line convex-queries/no-clock -- access: whose visit is today; asked again each day through `seenOn`
    const day = resortDayRange();
    const answer = (rows: DayRow[], more: boolean) => ({ date: day.date, dayEndsAt: day.end, rows, count: rows.length, more });
    if (!Number.isInteger(args.limit) || args.limit < 1 || args.limit > DAY_MAX) refuse('invalid_input', `Ask for 1 to ${DAY_MAX} visits.`);
    if (!await seesToday(ctx, actor)) return answer([], false);
    const reader = await dayReader(ctx, actor);
    if (args.source === 'stays') {
      const { stays, more } = await todaysStays(ctx);
      const entries = await reader.stays(stays.slice(0, args.limit));
      return answer(entries.map(entry => entry.row), more || stays.length > args.limit);
    }
    const [found, late] = await Promise.all([todaysAppointments(ctx).take(args.limit + 1), lateAppointments(ctx)]);
    const entries = await reader.appointments([...late, ...found.slice(0, args.limit)]);
    return answer(entries.map(entry => entry.row), found.length > args.limit);
  },
});

const nextResult = v.union(v.null(), row);
/** The next customer this person can do something for, never one a colleague is with. */
export const next = customerQuery({
  permission: 'any',
  args: { after: v.optional(v.string()) },
  returns: nextResult,
  handler: async (ctx, args): Promise<Infer<typeof nextResult>> => {
    const actor = ctx.customerStaff;
    if (!await seesToday(ctx, actor)) return null;
    const [reader, appointments, late, { stays }] = await Promise.all([
      dayReader(ctx, actor), todaysAppointments(ctx).take(DAY_MAX), lateAppointments(ctx), todaysStays(ctx),
    ]);
    // Their own visits first, then by time, a page at a time until there is someone.
    const ordered = [...late, ...appointments].sort((a, b) => Number(b.staffId === reader.selfId) - Number(a.staffId === reader.selfId));
    const [entries, first] = await Promise.all([reader.stays(stays.slice(0, DAY_LIMIT)), reader.appointments(ordered.slice(0, DAY_LIMIT))]);
    entries.push(...first);
    for (let from = DAY_LIMIT; ; from += DAY_LIMIT) {
      const found = nextEntry(entries, args.after);
      if (found) return found.row;
      if (from >= ordered.length) return null;
      entries.push(...await reader.appointments(ordered.slice(from, from + DAY_LIMIT)));
    }
  },
});

const contactResult = v.object({
  phone: v.union(v.null(), v.string()), email: v.union(v.null(), v.string()), language: v.union(v.null(), messageLanguage),
  /** Only with the right to open Chats. */
  conversationId: v.union(v.null(), v.id('conversations')),
  chatChannel: v.union(v.null(), v.string()),
  /** For updateContact. */
  revision: v.number(),
  lineUrl: v.union(v.null(), v.string()), whatsappUrl: v.union(v.null(), v.string()),
});
/** Ways to reach the customer that are already on file. */
export const contact = customerQuery({
  permission: 'book',
  args: { customerId: v.id('customers') },
  returns: contactResult,
  handler: async (ctx, args): Promise<Infer<typeof contactResult>> => {
    const { actor, customer, customerIds } = await requireCustomerSubject(ctx, 'book', args.customerId);
    const chats = actor.capabilities.chats ? (await Promise.all(customerIds.map(id => ctx.db.query('conversations')
      .withIndex('by_customerId_and_createdAt', q => q.eq('customerId', id)).order('desc').first()))).flatMap(chat => chat ? [chat] : []) : [];
    const chat = chats.sort((a, b) => b.createdAt - a.createdAt)[0];
    // Someone who works only at another branch opens the visit, and reaches none of the resort's guests.
    const here = await worksAtResort(ctx, actor), e164 = here ? identityPhone(customer.phone) : null;
    return {
      phone: here && customer.phone || null, email: here && customer.email || null, language: null,
      conversationId: chat?._id ?? null, chatChannel: chat?.channel ?? null,
      revision: customer.revision ?? 0,
      // No LINE address is stored for a customer; a LINE chat opens from `conversationId`.
      lineUrl: null, whatsappUrl: e164 ? `https://wa.me/${e164.slice(1)}` : null,
    };
  },
});

const updateContactResult = v.union(
  v.object({ kind: v.literal('saved'), revision: v.number() }),
  /** Another customer has this phone or email. Nothing changed, and nothing says who. */
  v.object({ kind: v.literal('taken') }),
  v.object({ kind: v.literal('limited'), retryAt: v.number() }),
);
/** Changes the phone or email on file; null takes it off, absent leaves it. Through the customer rules in pos/model. */
export const updateContact = customerMutation({
  permission: 'book',
  args: {
    customerId: v.id('customers'), expectedRevision: v.number(),
    phone: v.optional(v.union(v.null(), v.string())), email: v.optional(v.union(v.null(), v.string())),
  },
  returns: updateContactResult,
  handler: async (ctx, args): Promise<Infer<typeof updateContactResult>> => {
    const { actor, customer, customerIds } = await requireCustomerSubject(ctx, 'book', args.customerId);
    if (!await worksAtResort(ctx, actor)) refuse('not_authorized', 'Only the resort can change this customer. Ask someone who works there.');
    const input = {
      name: customer.name, notes: customer.notes,
      phone: args.phone === undefined ? customer.phone : args.phone ?? undefined,
      email: args.email === undefined ? customer.email : args.email ?? undefined,
    };
    const next = cleanCustomer(input, customer.phone);
    const changed = [
      next.phoneDigits && next.phoneDigits !== customer.phoneDigits ? next.phone : undefined,
      next.emailNormalized && next.emailNormalized !== customer.emailNormalized ? next.emailNormalized : undefined,
    ].filter(value => value !== undefined);
    // The same values again (a retry) change nothing, whatever revision the page had.
    if (next.phone === customer.phone && next.email === customer.email) return { kind: 'saved', revision: customer.revision ?? 0 };
    for (const value of changed) {
      const retryAt = await guessWait(ctx, actor);
      if (retryAt !== null) return { kind: 'limited', retryAt };
      if ((await profilesByContact(ctx, value)).some(other => !customerIds.includes(other._id))) {
        await countGuess(ctx, actor);
        return { kind: 'taken' };
      }
    }
    return { kind: 'saved', revision: await updateCustomerRecord(ctx, customer, args.expectedRevision, input, actor.email) };
  },
});

const freeTimesResult = v.array(v.object({ start: v.number(), staff: v.array(v.object({ id: v.id('staff'), name: v.string() })) }));
export const freeTimes = customerQuery({
  permission: 'book',
  args: {
    serviceId: v.id('services'), durationMin: v.optional(v.number()), date: v.string(), preferStaffId: v.optional(v.id('staff')),
    /** Minutes of the extras booked with it, so only times that fit them show. */
    extraMin: v.optional(v.number()),
  },
  returns: freeTimesResult,
  handler: async (ctx, args): Promise<Infer<typeof freeTimesResult>> => {
    if (!await seesToday(ctx, ctx.customerStaff)) refuse('not_authorized', 'Not authorized');
    return freeStarts(ctx, args);
  },
});

const bookingChoice = v.object({
  serviceId: v.id('services'), durationMin: v.union(v.null(), v.number()),
  /** Null: that person no longer does this service; staff choose who. */
  staffId: v.union(v.null(), v.id('staff')),
});
/** `price` in satang, the calendar's: the lowest of a range, and then `maxPrice` the highest. Only with `money`. */
const length = v.object({ minutes: v.number(), price: v.optional(v.number()), maxPrice: v.optional(v.number()) });
const extra = v.object({ id: v.id('serviceAddOns'), name: v.string(), minutes: v.number(), price: v.optional(v.number()) });
const bookOptionsResult = v.object({
  /** What was booked last (or on the visit given): the page offers it again. */
  again: v.union(v.null(), bookingChoice),
  services: v.array(v.object({ id: v.id('services'), name: v.string(), durations: v.array(length) })),
  /** Questions this service's booking asks, for `serviceId` or else the one offered again. */
  /** The last visit's extras that are still sold with the service shown. */
  extras: v.array(extra),
  intake: v.union(v.null(), v.object({ revision: v.string(), fields: v.array(intakeFieldValidator) })),
  coming: v.array(v.object({
    appointmentId: v.id('appointments'), revision: v.number(), start: v.number(), what: v.string(), serviceId: v.id('services'),
    durationMin: v.number(), staffId: v.id('staff'), withName: v.string(),
    /** Money has been taken for it: cancelling leaves it for the Money tab. */
    paid: v.boolean(), extraMin: v.number(),
  })),
  /** The doctor's "next check in N months". */
  planMonths: v.union(v.null(), v.number()),
});
/** Everything the Book next panel needs beside the free times. */
export const bookOptions = customerQuery({
  permission: 'book',
  args: { customerId: v.id('customers'), visit: v.optional(v.string()), serviceId: v.optional(v.id('services')) },
  returns: bookOptionsResult,
  handler: async (ctx, args): Promise<Infer<typeof bookOptionsResult>> => {
    const { actor, customerIds } = await requireCustomerSubject(ctx, 'book', args.customerId);
    const [services, coming, last, months] = await Promise.all([
      bookableServices(ctx), comingAppointments(ctx, customerIds), lastAppointment(ctx, customerIds), planMonths(ctx, actor, customerIds),
    ]);
    const address = parseVisitKey(args.visit);
    const given = address?.kind === 'appointment' ? ctx.db.normalizeId('appointments', address.appointmentId) : null;
    const shown = given ? await ctx.db.get(given) : null;
    const source = shown?.attendeeId && customerIds.includes(shown.attendeeId) ? shown : last;
    const before = source && services.find(service => service._id === source.serviceId);
    // Never another service than the one they had: with none to repeat, staff choose.
    const money = actor.permissions.includes('money');
    const again = before ? {
      serviceId: before._id, durationMin: source.serviceDurationMin ?? null,
      staffId: before.staffIds.includes(source.staffId) ? source.staffId : null,
    } : null;
    const asked = services.find(service => service._id === (args.serviceId ?? again?.serviceId));
    const intake = asked ? await resolveAppointmentIntake(ctx, asked) : null;
    return {
      again,
      services: services.map(service => ({ id: service._id, name: service.name, durations: serviceOptions(service).map(option => ({
        minutes: option.durationMin,
        ...(!money ? {} : option.rangedPrice ? { price: option.rangedPrice.minimum, maxPrice: option.rangedPrice.maximum } : { price: option.price }),
      })) })),
      extras: asked && source && asked._id === source.serviceId
        ? (await extrasStillSold(ctx, asked, source)).map(({ price, ...item }) => ({ ...item, ...(money ? { price } : {}) })) : [],
      intake: intake ? { revision: intake.revision, fields: intake.fields } : null,
      coming: await Promise.all(coming.map(async appointment => ({
        appointmentId: appointment._id, revision: appointment.revision ?? 0, start: appointment.start,
        what: appointment.serviceNameSnapshot ?? 'Service', serviceId: appointment.serviceId,
        durationMin: appointment.serviceDurationMin ?? Math.round((appointment.end - appointment.start) / 60_000) - appointmentAddOnsMinutes(appointment), staffId: appointment.staffId,
        extraMin: appointmentAddOnsMinutes(appointment),
        withName: (await ctx.db.get(appointment.staffId))?.name ?? appointment.staffNameSnapshot ?? '',
        paid: (appointment.amountPaid ?? 0) > (appointment.amountRefunded ?? 0),
      }))),
      planMonths: months,
    };
  },
});

const bookNextResult = v.object({ appointmentId: v.id('appointments'), revision: v.number(), visit: v.string() });
export const bookNext = customerMutation({
  permission: 'book',
  args: {
    customerId: v.id('customers'), serviceId: v.id('services'), durationMin: v.optional(v.number()), staffId: v.id('staff'), start: v.number(),
    /** The extras ticked, priced as the calendar prices them now. */
    addOnIds: v.optional(v.array(v.id('serviceAddOns'))),
    /** The service's required booking questions, as createAppointment takes them. */
    intakeRevision: v.optional(v.string()), intakeAnswers: v.optional(intakeAnswersValidator),
  },
  returns: bookNextResult,
  handler: async (ctx, args): Promise<Infer<typeof bookNextResult>> => {
    const { actor, customer, customerIds } = await requireCustomerSubject(ctx, 'book', args.customerId);
    const booked = (appointmentId: Id<'appointments'>, revision: number) => ({ appointmentId, revision, visit: visitKey({ kind: 'appointment', appointmentId }) });
    // A retry or a second tap: this customer already has exactly this booking.
    const same = (await comingAppointments(ctx, customerIds)).find(row => row.start === args.start && row.staffId === args.staffId && row.serviceId === args.serviceId);
    if (same) return booked(same._id, same.revision ?? 0);
    if (args.start <= Date.now()) refuse('refused', 'That time has already passed. Choose a later time.');
    const { appointmentId } = await createDeskAppointment(ctx, {
      serviceId: args.serviceId, durationMin: args.durationMin, addOnIds: args.addOnIds, staffId: args.staffId, start: args.start,
      guestName: customer.name, guestPhone: customer.phone ?? '', ...(customer.email ? { guestEmail: customer.email } : {}),
      ...(args.intakeRevision !== undefined ? { intakeRevision: args.intakeRevision, intakeAnswers: args.intakeAnswers ?? {} } : {}),
    }, { actor: actor.email, canAttachStay: false, past: 'refuse' });
    await linkAppointmentCustomer(ctx, { appointmentId, expectedRevision: 0, customerId: customer._id, reason: 'Booked again from the customer page' }, actor.email);
    return booked(appointmentId, (await ctx.db.get(appointmentId))!.revision ?? 0);
  },
});

const nextChange = { customerId: v.id('customers'), appointmentId: v.id('appointments'), expectedAppointmentRevision: v.number() };
const nextChanged = v.object({ appointmentRevision: v.number() });

/** This customer's appointment that has not begun; anything else is refused. */
async function theirAppointment(ctx: MutationCtx, customerIds: readonly Id<'customers'>[], appointmentId: Id<'appointments'>) {
  const appointment = await ctx.db.get(appointmentId);
  if (!appointment?.attendeeId || !customerIds.includes(appointment.attendeeId)) refuse('refused', 'This booking isn’t this customer’s.');
  return appointment;
}
const assertNotBegun = (status: string) => {
  if (status !== 'booked' && status !== 'arrived') refuse('refused', 'This visit has already begun or ended.');
};

/** Moves a coming appointment of this customer. */
export const moveNext = customerMutation({
  permission: 'book',
  args: { ...nextChange, start: v.number(), staffId: v.id('staff'), tellGuest: v.optional(v.boolean()) },
  returns: nextChanged,
  handler: async (ctx, args): Promise<Infer<typeof nextChanged>> => {
    const { actor, customerIds } = await requireCustomerSubject(ctx, 'book', args.customerId);
    const appointment = await theirAppointment(ctx, customerIds, args.appointmentId);
    if (appointment.start === args.start && appointment.staffId === args.staffId) return { appointmentRevision: appointment.revision ?? 0 };
    assertNotBegun(appointment.status);
    if (args.start <= Date.now()) refuse('refused', 'That time has already passed. Choose a later time.');
    await moveAppointment(ctx, { appointmentId: appointment._id, expectedRevision: args.expectedAppointmentRevision, start: args.start, staffId: args.staffId, tellGuest: args.tellGuest }, actor.email);
    return { appointmentRevision: (await ctx.db.get(appointment._id))!.revision ?? 0 };
  },
});

/** Cancels it, under the same checks. Money already paid stays for the Money tab. */
export const cancelNext = customerMutation({
  permission: 'book',
  args: { ...nextChange, reason: v.string(), tellGuest: v.optional(v.boolean()) },
  returns: nextChanged,
  handler: async (ctx, args): Promise<Infer<typeof nextChanged>> => {
    const { actor, customerIds } = await requireCustomerSubject(ctx, 'book', args.customerId);
    const appointment = await theirAppointment(ctx, customerIds, args.appointmentId);
    if (appointment.status === 'cancelled') return { appointmentRevision: appointment.revision ?? 0 };
    assertNotBegun(appointment.status);
    assertFresh(appointment, args.expectedAppointmentRevision);
    await cancelAppointmentRecord(ctx, appointment, { actor: actor.email, reason: args.reason, tellGuest: args.tellGuest });
    return { appointmentRevision: (await ctx.db.get(appointment._id))!.revision ?? 0 };
  },
});

const linkCustomerResult = v.union(
  v.object({
    kind: v.literal('linked'), visit: v.string(), customerId: v.id('customers'),
    /** The doctor's rule of this person, to say at once; never why. Without `care` only that there is one. */
    rule: v.union(v.null(), v.literal('hold'), v.literal('gentle'), v.literal('doctor')),
  }),
  /** One answer for "no match" and "not allowed". */
  v.object({ kind: v.literal('noMatch') }),
  v.object({ kind: v.literal('limited'), retryAt: v.number() }),
);
/**
 * Links a customer to a visit that has none; the visit must be open to the person. With `openAll` the
 * customer comes from the search (`customerId`). Without it, from their whole phone number or email in
 * `match` (findLinkTarget), and failed tries are counted.
 */
export const linkCustomer = customerMutation({
  permission: 'book',
  args: { visit: v.string(), customerId: v.optional(v.id('customers')), match: v.optional(v.string()), expectedAppointmentRevision: v.optional(v.number()), expectedBookingRevision: v.optional(v.number()) },
  returns: linkCustomerResult,
  handler: async (ctx, args): Promise<Infer<typeof linkCustomerResult>> => {
    const { actor, source } = await requireVisitSubject(ctx, 'book', args.visit);
    const linked = (customerId: Id<'customers'>, rule: LinkedRule) => ({ kind: 'linked' as const, visit: args.visit, customerId, rule: toldRule(rule, actor.permissions.includes('care')) });
    // Refused before anything is looked up, so a visit that can't be linked never tests a number.
    if (source.customerId) {
      if (source.customerId === args.customerId) return linked(args.customerId, null);
      refuse('refused', 'This visit already has a customer.');
    }
    const stale = source.kind === 'appointment'
      ? args.expectedAppointmentRevision !== (source.appointment.revision ?? 0)
      : (args.expectedBookingRevision ?? 0) !== (source.booking.revision ?? 0);
    if (stale) refuse('visit_changed', 'Someone else changed this visit. Check it and try again.');
    const status = source.kind === 'appointment' ? source.appointment.status : source.booking.status;
    if (status === 'cancelled' || status === 'no_show') refuse('refused', 'This booking was cancelled or marked as a no-show.');
    const retryAt = await guessWait(ctx, actor);
    if (retryAt !== null) return { kind: 'limited', retryAt };
    const customer = await findLinkTarget(ctx, actor, args);
    if (!customer) {
      await countGuess(ctx, actor);
      return { kind: 'noMatch' };
    }
    if (source.kind === 'stay') {
      const { booking } = source;
      // Nobody, or an erased record that is being replaced.
      await staffLinkGuest(ctx, booking, customer, { customerId: booking.customerId ?? null, source: booking.customerLink?.source ?? null, review: booking.customerLinkReview === 'pending' }, actor.email);
      return linked(customer._id, null);
    }
    const before = await relinkState(ctx, source.appointment);
    await linkAppointmentCustomer(ctx, { appointmentId: source.appointment._id, expectedRevision: source.appointment.revision ?? 0, customerId: customer._id, reason: 'Linked from the customer page' }, actor.email);
    return linked(customer._id, await afterRelink(ctx, source.appointment._id, before, actor.email));
  },
});

const createCustomerResult = v.union(
  v.object({ kind: v.literal('created'), customerId: v.id('customers') }),
  /** Someone has this phone or email already, so nothing was made. Without `openAll` the list is empty. */
  v.object({ kind: v.literal('same'), customers: v.array(v.object({ id: v.id('customers'), name: v.string(), contact: maskedContact })) }),
  v.object({ kind: v.literal('limited'), retryAt: v.number() }),
);
/** A retry of the same new customer answers with the one made, for this long. */
const RETRY_MS = 10 * 60_000;
/** `anyway` makes one after someone with `openAll` looked at `same`. */
export const createCustomer = customerMutation({
  permission: 'book',
  args: { name: v.string(), phone: v.optional(v.string()), email: v.optional(v.string()), anyway: v.boolean() },
  returns: createCustomerResult,
  handler: async (ctx, args): Promise<Infer<typeof createCustomerResult>> => {
    const actor = ctx.customerStaff;
    if (!await seesToday(ctx, actor)) refuse('not_authorized', 'Not authorized');
    const input = { name: args.name, phone: args.phone, email: args.email };
    const profile = cleanCustomer(input);
    // Only someone who can see who has the number may decide to add another profile with it.
    const anyway = args.anyway && actor.permissions.includes('openAll');
    if (!anyway) {
      const retryAt = await guessWait(ctx, actor);
      if (retryAt !== null) return { kind: 'limited', retryAt };
    }
    const found = new Map((await Promise.all([profile.phone, profile.emailNormalized].map(value => value ? profilesByContact(ctx, value) : [])))
      .flat().map(customer => [customer._id, customer]));
    const made = [...found.values()].find(customer => customer.createdBy === actor.email && customer.createdAt > Date.now() - RETRY_MS
      && customer.name === profile.name && customer.phone === profile.phone && customer.email === profile.email);
    if (made) return { kind: 'created', customerId: made._id };
    if (!anyway && found.size) {
      await countGuess(ctx, actor);
      const open = actor.permissions.includes('openAll') ? [...found.values()] : [];
      return { kind: 'same', customers: open.map(customer => ({ id: customer._id, name: customer.name, contact: maskContact(customer.phone, customer.email) })) };
    }
    return { kind: 'created', customerId: await createCustomerRecord(ctx, input, actor.email) };
  },
});

const stopResult = v.union(
  /** The one answer for nobody, several people, and nothing to stop, so it tells nothing. */
  v.object({ kind: v.literal('done') }),
  v.object({ kind: v.literal('limited'), retryAt: v.number() }),
);
/**
 * A customer may withdraw their health agreement, or ask to stop their results links, on a day without a
 * visit. Found by whole phone number or email (exactCustomer). It shows nothing, every lookup counts toward
 * the same limit, found or not, and each stop is kept in history with who and when.
 */
export const stopSharing = customerMutation({
  permission: 'healthAdd',
  args: { match: v.string(), what: v.union(v.literal('consent'), v.literal('links')), language, operationKey: v.string() },
  returns: stopResult,
  handler: async (ctx, args): Promise<Infer<typeof stopResult>> => {
    const actor = ctx.customerStaff;
    if (!await seesToday(ctx, actor)) refuse('not_authorized', 'Not authorized');
    if (!wholeContact(args.match.trim())) refuse('invalid_input', 'Enter their whole phone number or email.');
    const retryAt = await guessWait(ctx, actor);
    if (retryAt !== null) return { kind: 'limited', retryAt };
    await countGuess(ctx, actor);
    const customer = await exactCustomer(ctx, args.match);
    if (!customer) return { kind: 'done' };
    const customerIds = await customerIdSet(ctx, customer._id);
    const consent = args.what === 'consent';
    // The same request sent again undoes no agreement given since. So it is known, one that changes nothing is recorded
    // too, but nothing is for a customer who was never asked: that would say they withdrew.
    const before = consent ? await ctx.db.query('healthConsents').withIndex('by_operationKey', q => q.eq('operationKey', args.operationKey)).first() : null;
    if (before && customerIds.includes(before.customerId)) return { kind: 'done' };
    const standing = consent ? await consentStanding(ctx, customerIds) : null;
    const withdrawn = standing?.counts === true;
    if (standing) {
      await ctx.db.insert('healthConsents', {
        customerId: customer._id, state: 'withdrawn', wordingVersion: HEALTH_CONSENT_VERSION, language: args.language, how: 'said_in_person',
        operationKey: args.operationKey, by: actor.email, at: Date.now(),
      });
    }
    const links = await stopLinks(ctx, customerIds);
    if (withdrawn || links) {
      await appendRecordHistory(ctx, { entityType: 'customerSharing', entityId: customer._id, actor: actor.email, kind: 'stopped', after: { what: args.what, consentWithdrawn: withdrawn, links } });
    }
    return { kind: 'done' };
  },
});

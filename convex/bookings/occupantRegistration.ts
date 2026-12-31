import { ConvexError, v } from 'convex/values';
import { internal } from '../_generated/api';
import type { Doc, Id } from '../_generated/dataModel';
import type { MutationCtx, QueryCtx } from '../_generated/server';
import { canAccessGuestRegistration, deskCustomerMutation, deskCustomerQuery, internalMutation, type StaffActor } from '../auth/model';
import { reachesStay } from '../pos/model';
import { registrationRevealPurpose } from './validators';
import { resolvePropertyIntake } from '../settings/model';
import { applicableIntakeFields, intakeAnswersValidator, intakeFieldValidator, validateIntakeAnswers } from '../shared/intakeRules';

type RegistrationCtx = QueryCtx & { staff: StaffActor };
const MAX_ROSTER_ROWS = 200;
const MAX_ACTIVE_OCCUPANTS = 50;
const PURGE_BATCH_SIZE = 100;
const MS_PER_DAY = 86_400_000;
const target = { bookingId: v.id('bookings'), propertyId: v.id('properties') };
const occupantTarget = { ...target, occupantId: v.id('stayingGuests') };
const correctionReason = v.union(v.literal('duplicate'), v.literal('did_not_stay'), v.literal('wrong_villa'), v.literal('headcount_changed'));

async function authorizedBooking(ctx: RegistrationCtx, args: { bookingId: Id<'bookings'>; propertyId: Id<'properties'> }) {
  const booking = await ctx.db.get(args.bookingId);
  if (!booking || booking.propertyId !== args.propertyId || !await canAccessGuestRegistration(ctx, ctx.staff, booking.propertyId) || !await reachesStay(ctx, ctx.staff, booking)) return null;
  return booking;
}

async function authorizedOccupant(ctx: RegistrationCtx, args: {
  bookingId: Id<'bookings'>; propertyId: Id<'properties'>; occupantId: Id<'stayingGuests'>;
}) {
  const booking = await authorizedBooking(ctx, args);
  if (!booking) throw new ConvexError('Guest register unavailable for this booking and villa.');
  const guest = await ctx.db.get(args.occupantId);
  if (!guest || guest.bookingId !== booking._id || guest.propertyId !== booking.propertyId) {
    throw new ConvexError('Guest registration unavailable.');
  }
  return { booking, guest };
}

function canEditRegistration(booking: Doc<'bookings'>) {
  return booking.status === 'confirmed' || booking.status === 'completed';
}

function guestRows(ctx: QueryCtx, booking: Doc<'bookings'>) {
  return ctx.db.query('stayingGuests').withIndex('by_bookingId_and_propertyId', q => q
    .eq('bookingId', booking._id).eq('propertyId', booking.propertyId));
}

/** The first number no guest on the register has: what the next row on the screen already says. */
function freeNumber(rows: Doc<'stayingGuests'>[]) {
  const taken = new Set(rows.flatMap(row => row.status === 'removed' ? [] : [row.number]));
  let number = 1;
  while (taken.has(number)) number += 1;
  return number;
}

function registrationFor(ctx: QueryCtx, occupantId: Id<'stayingGuests'>) {
  return ctx.db.query('occupantRegistrations').withIndex('by_occupantId', q => q.eq('occupantId', occupantId)).unique();
}

function replay(ctx: QueryCtx, occupantId: Id<'stayingGuests'>, kind: 'confirmed' | 'removed', requestId: string) {
  return ctx.db.query('occupantRegistrationEvents').withIndex('by_occupantId_and_kind_and_requestId', q => q
    .eq('occupantId', occupantId).eq('kind', kind).eq('requestId', requestId)).unique();
}

function validRequestId(requestId: string) {
  if (!/^[\da-f]{8}-[\da-f]{4}-4[\da-f]{3}-[89ab][\da-f]{3}-[\da-f]{12}$/i.test(requestId)) {
    throw new ConvexError('Invalid registration request. Reopen the guest form and try again.');
  }
}

function assertOccupantRevision(guest: Doc<'stayingGuests'>, expected: number) {
  if (guest.revision !== expected) {
    throw new ConvexError({ code: 'REGISTRATION_CONFLICT', message: 'This guest changed at another desk. Reopen the guest form to review.' });
  }
}

function audit(
  ctx: MutationCtx,
  guest: Pick<Doc<'stayingGuests'>, '_id' | 'bookingId' | 'propertyId' | 'revision'>,
  event: Pick<Doc<'occupantRegistrationEvents'>, 'actor' | 'kind' | 'requestId' | 'reason' | 'purpose'>,
) {
  return ctx.db.insert('occupantRegistrationEvents', {
    bookingId: guest.bookingId, propertyId: guest.propertyId, occupantId: guest._id, revision: guest.revision,
    ...event, at: Date.now(),
  });
}

export const roster = deskCustomerQuery({
  capability: 'guestRegistration',
  permission: 'ids',
  args: target,
  returns: v.union(v.null(), v.object({
    canAdd: v.boolean(), canEdit: v.boolean(), scannerDocuments: v.array(v.string()),
    /** Guests the booking is for. */
    expected: v.number(),
    guests: v.array(v.object({
      id: v.id('stayingGuests'), number: v.number(), revision: v.number(),
      status: v.union(v.literal('pending'), v.literal('registered'), v.literal('expired')),
      maskedDocument: v.union(v.null(), v.literal('••••')),
    })),
  })),
  handler: async (ctx, args) => {
    const booking = await authorizedBooking(ctx, args);
    if (!booking) return null;
    const profile = await resolvePropertyIntake(ctx, booking.propertyId);
    const rows = await guestRows(ctx, booking).take(MAX_ROSTER_ROWS);
    const guests = rows.flatMap(row => row.status === 'removed' ? [] : [{
      id: row._id, number: row.number, revision: row.revision, status: row.status,
      maskedDocument: row.hasDocumentNumber ? '••••' as const : null,
    }]);
    if (!profile.enabled && guests.length === 0) return null;
    const canEdit = profile.enabled && canEditRegistration(booking);
    return {
      guests, canEdit, expected: booking.guests,
      canAdd: canEdit && booking.status === 'confirmed' && guests.length < MAX_ACTIVE_OCCUPANTS && rows.length < MAX_ROSTER_ROWS,
      scannerDocuments: canEdit && profile.scanner.enabled ? profile.scanner.documents : [],
    };
  },
});

export const addGuest = deskCustomerMutation({
  capability: 'guestRegistration',
  permission: 'ids',
  args: { ...target, requestId: v.string(), /** The empty row that was tapped. */ number: v.optional(v.number()) },
  returns: v.id('stayingGuests'),
  handler: async (ctx, args) => {
    validRequestId(args.requestId);
    const booking = await authorizedBooking(ctx, args);
    if (!booking || !(await resolvePropertyIntake(ctx, booking.propertyId)).enabled) throw new ConvexError('Guest registration is unavailable.');
    const prior = await ctx.db.query('stayingGuests').withIndex('by_bookingId_and_propertyId_and_addRequestId', q => q
      .eq('bookingId', booking._id).eq('propertyId', booking.propertyId).eq('addRequestId', args.requestId)).unique();
    if (prior) return prior._id;
    if (booking.status !== 'confirmed') throw new ConvexError('Confirm the stay before adding staying guests.');
    const rows = await guestRows(ctx, booking).take(MAX_ROSTER_ROWS);
    if (rows.length >= MAX_ROSTER_ROWS || rows.filter(row => row.status !== 'removed').length >= MAX_ACTIVE_OCCUPANTS) {
      throw new ConvexError('This booking has reached the staying guest limit.');
    }
    const number = args.number ?? freeNumber(rows);
    if (!Number.isInteger(number) || number < 1 || number > MAX_ROSTER_ROWS) throw new ConvexError('Invalid registration request. Reopen the guest form and try again.');
    if (rows.some(row => row.status !== 'removed' && row.number === number)) throw new ConvexError(`Guest ${number} was just added at another desk.`);
    const guest = {
      bookingId: booking._id, propertyId: booking.propertyId, number,
      revision: 0, status: 'pending' as const, hasDocumentNumber: false, addRequestId: args.requestId,
    };
    const id = await ctx.db.insert('stayingGuests', guest);
    await audit(ctx, { ...guest, _id: id }, { kind: 'added', actor: ctx.staff.email });
    return id;
  },
});

export const openForEdit = deskCustomerMutation({
  capability: 'guestRegistration',
  permission: 'ids',
  args: occupantTarget,
  returns: v.object({
    revision: v.number(), profileRevision: v.string(), fields: v.array(intakeFieldValidator),
    notice: v.string(), retentionDays: v.number(), purgeAt: v.union(v.null(), v.number()), scannerDocuments: v.array(v.string()), hasSavedDocumentNumber: v.boolean(), answers: intakeAnswersValidator,
  }),
  handler: async (ctx, args) => {
    const { booking, guest } = await authorizedOccupant(ctx, args);
    const profile = await resolvePropertyIntake(ctx, booking.propertyId);
    if (!profile.enabled || !canEditRegistration(booking) || guest.status === 'removed' || guest.status === 'expired') {
      throw new ConvexError('This guest cannot be edited.');
    }
    const registration = await registrationFor(ctx, guest._id);
    if (registration && registration.purgeAt <= Date.now()) throw new ConvexError('This registration has expired.');
    const stored = registration?.answers ?? {};
    const allowed = applicableIntakeFields(profile.fields, 'arrival', 'registration', stored);
    const hasSavedDocumentNumber = typeof stored.documentNumber === 'string' && allowed.some(field => field.key === 'documentNumber');
    const answers = Object.fromEntries(allowed.flatMap(field =>
      field.key !== 'documentNumber' && Object.prototype.hasOwnProperty.call(stored, field.key) ? [[field.key, stored[field.key]]] : []));
    if (registration) await audit(ctx, guest, { kind: 'opened_for_edit', actor: ctx.staff.email });
    return {
      revision: guest.revision, profileRevision: profile.revision, fields: profile.fields,
      notice: profile.notice, retentionDays: profile.retentionDays, purgeAt: registration?.purgeAt ?? null,
      scannerDocuments: profile.scanner.documents, hasSavedDocumentNumber, answers,
    };
  },
});

export const revealDocumentNumber = deskCustomerMutation({
  capability: 'guestRegistration',
  permission: 'ids',
  args: { ...occupantTarget, expectedRevision: v.number(), purpose: registrationRevealPurpose },
  returns: v.string(),
  handler: async (ctx, args) => {
    const { booking, guest } = await authorizedOccupant(ctx, args);
    const profile = await resolvePropertyIntake(ctx, booking.propertyId);
    if (!profile.enabled || !canEditRegistration(booking) || guest.status !== 'registered') {
      throw new ConvexError('The saved document number is unavailable.');
    }
    assertOccupantRevision(guest, args.expectedRevision);
    const record = await registrationFor(ctx, guest._id);
    if (!record || record.purgeAt <= Date.now()) throw new ConvexError('This registration has expired.');
    const fields = applicableIntakeFields(profile.fields, 'arrival', 'registration', record.answers);
    const number = record.answers.documentNumber;
    if (typeof number !== 'string' || !fields.some(field => field.key === 'documentNumber')) {
      throw new ConvexError('The saved document number is unavailable.');
    }
    await audit(ctx, guest, { kind: 'revealed_document_number', actor: ctx.staff.email, purpose: args.purpose });
    return number;
  },
});

export const confirmRegistration = deskCustomerMutation({
  capability: 'guestRegistration',
  permission: 'ids',
  args: { ...occupantTarget, expectedRevision: v.number(), profileRevision: v.string(), requestId: v.string(), answers: intakeAnswersValidator },
  returns: v.number(),
  handler: async (ctx, args) => {
    validRequestId(args.requestId);
    const { booking, guest } = await authorizedOccupant(ctx, args);
    const prior = await replay(ctx, guest._id, 'confirmed', args.requestId);
    if (prior) {
      if (prior.actor !== ctx.staff.email || prior.revision !== args.expectedRevision + 1) {
        throw new ConvexError('This registration request has already been used.');
      }
      return prior.revision;
    }
    const profile = await resolvePropertyIntake(ctx, booking.propertyId);
    if (!profile.enabled || !canEditRegistration(booking) || guest.status === 'removed' || guest.status === 'expired') {
      throw new ConvexError('This guest cannot be registered.');
    }
    assertOccupantRevision(guest, args.expectedRevision);
    if (profile.revision !== args.profileRevision) {
      throw new ConvexError({ code: 'REGISTRATION_CONFLICT', message: 'Registration rules changed. Reopen the guest form to review.' });
    }
    const old = await registrationFor(ctx, guest._id);
    const now = Date.now();
    if (old && old.purgeAt <= now) throw new ConvexError('This registration has expired.');
    const previousNumber = old?.answers.documentNumber;
    const preserveNumber = typeof previousNumber === 'string' && args.answers.documentNumber === undefined &&
      args.answers.documentType === old?.answers.documentType &&
      applicableIntakeFields(profile.fields, 'arrival', 'registration', args.answers).some(field => field.key === 'documentNumber');
    let answers;
    try {
      answers = validateIntakeAnswers(profile.fields, 'arrival', 'registration',
        preserveNumber ? { ...args.answers, documentNumber: previousNumber } : args.answers);
    } catch {
      throw new ConvexError('Check the required registration fields and accepted values.');
    }
    const purgeAt = Math.min(old?.purgeAt ?? Infinity, now + profile.retentionDays * MS_PER_DAY);
    const details = { profileRevision: profile.revision, answers, purgeAt };
    if (old) await ctx.db.patch(old._id, details);
    else await ctx.db.insert('occupantRegistrations', { occupantId: guest._id, ...details });
    const revision = guest.revision + 1;
    await ctx.db.patch(guest._id, { status: 'registered', revision, hasDocumentNumber: Boolean(answers.documentNumber) });
    await audit(ctx, { ...guest, revision }, { kind: 'confirmed', actor: ctx.staff.email, requestId: args.requestId });
    return revision;
  },
});

export const removeGuest = deskCustomerMutation({
  capability: 'guestRegistration',
  permission: 'ids',
  args: { ...occupantTarget, expectedRevision: v.number(), requestId: v.string(), reason: correctionReason },
  returns: v.null(),
  handler: async (ctx, args) => {
    validRequestId(args.requestId);
    const { guest } = await authorizedOccupant(ctx, args);
    const prior = await replay(ctx, guest._id, 'removed', args.requestId);
    if (prior && prior.actor === ctx.staff.email && prior.revision === args.expectedRevision + 1 && prior.reason === args.reason) return null;
    assertOccupantRevision(guest, args.expectedRevision);
    if (guest.status === 'removed') throw new ConvexError('This guest was already removed.');
    const revision = guest.revision + 1;
    await ctx.db.patch(guest._id, { status: 'removed', revision, hasDocumentNumber: false });
    await audit(ctx, { ...guest, revision }, { kind: 'removed', actor: ctx.staff.email, reason: args.reason, requestId: args.requestId });
    return null;
  },
});

export const purgeExpired = internalMutation({
  args: {},
  returns: v.number(),
  handler: async ctx => {
    const rows = await ctx.db.query('occupantRegistrations').withIndex('by_purgeAt', q => q.lte('purgeAt', Date.now())).take(PURGE_BATCH_SIZE);
    for (const row of rows) {
      const guest = await ctx.db.get(row.occupantId);
      if (guest) {
        const revision = guest.revision + 1;
        await ctx.db.patch(guest._id, { status: guest.status === 'removed' ? 'removed' : 'expired', revision, hasDocumentNumber: false });
        await audit(ctx, { ...guest, revision }, { kind: 'purged' });
      }
      await ctx.db.delete(row._id);
    }
    if (rows.length === PURGE_BATCH_SIZE) await ctx.scheduler.runAfter(0, internal.bookings.occupantRegistration.purgeExpired, {});
    return rows.length;
  },
});

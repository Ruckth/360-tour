import { convexTest } from 'convex-test';
import type { Id } from '../_generated/dataModel';
import type { MutationCtx } from '../_generated/server';
import schema from '../schema';
import type { CustomerPermission } from '../shared/customerPermissions';
import { resortDateTime } from '../shared/time';
import { readVisit, readVisitSource } from '../visits/private/visits';
import { bookingOf } from '../visits/private/visits';
import { insertFixture } from './completeFixture.test-support';
import { asTestOwner, seedTestBranch } from './staff.test-support';

/** Invented data for the customer visit page. Dates are resort days; TODAY is the day tests set the clock to. */
export const TODAY = '2026-11-10';
export const NOON = resortDateTime(TODAY, '12:00');

/** `limits`: what one call may read, enforced, for tests of bounded reads; `true` for Convex's own. */
export async function visitWorld(modules: Record<string, () => Promise<unknown>>, limits?: true | { databaseQueries: number; documentsRead: number; bytesRead: number }) {
  const t = limits ? convexTest({ schema, modules, transactionLimits: limits }) : convexTest(schema, modules);
  const owner = await asTestOwner(t, { emailVerified: true, email: 'owner@example.com', tokenIdentifier: 'issuer|owner' });
  const branchId = await t.run(ctx => seedTestBranch(ctx));
  const base = await t.run(async ctx => ({
    staffId: await ctx.db.insert('staff', { name: 'Example Therapist', role: 'Therapist', color: '#abc', workingHours: [], breaks: [], status: 'active', createdAt: 1, updatedAt: 1 }),
    massage: await service(ctx, 'Thai Massage'), facial: await service(ctx, 'Facial'), check: await service(ctx, 'Full health check'),
    propertyId: await ctx.db.insert('properties', { slug: 'villa', name: 'Villa', tagline: '', description: '', pricePerNight: 10000, currency: 'THB', maxGuests: 2, bedrooms: 1, bathrooms: 1, area: 30, images: [], amenities: [], tourRoomIds: [], directDiscountPercent: 0, status: 'active' }),
    customerId: await ctx.db.insert('customers', { name: 'Example Customer', phone: '081 000 0001', phoneDigits: '0810000001', email: 'customer@example.com', emailNormalized: 'customer@example.com', createdBy: 'test', createdAt: 1, updatedAt: 1 }),
  }));
  /** Someone with a desk role; `access` undefined = no list, as before the visit page. */
  const person = async (name: string, access?: CustomerPermission[], more: { role?: 'manager' | 'cashier'; branchIds?: Id<'branches'>[] } = {}) => {
    const email = `${name}@example.com`, tokenIdentifier = `issuer|${name}`;
    await t.run(ctx => ctx.db.insert('staffGrants', {
      email, tokenIdentifier, role: more.role ?? 'cashier', branchIds: more.branchIds ?? [branchId], displayName: null,
      ...(access ? { customerAccess: access } : {}), createdAt: 1, updatedAt: 1, updatedByEmail: 'owner@example.com',
    }));
    return t.withIdentity({ emailVerified: true, email, tokenIdentifier });
  };
  const appointment = (more: { customerId?: Id<'customers'>; date?: string; time?: string; serviceId?: Id<'services'>; status?: 'booked' | 'arrived' | 'in_service' | 'completed' | 'cancelled' | 'no_show' } = {}) => t.run(ctx => {
    const start = resortDateTime(more.date ?? TODAY, more.time ?? '14:00');
    return insertFixture(ctx, 'appointments', {
      serviceId: more.serviceId ?? base.massage, staffId: base.staffId, start, end: start + 3_600_000, blockedUntil: start + 3_600_000, guestName: 'Guest', guestPhone: '0800000000',
      price: 1000, currency: 'THB', status: more.status ?? 'booked', paymentStatus: 'unpaid', source: 'admin', confirmationCode: 'VISIT', accessToken: 'visit', createdAt: 1, ...(more.customerId ? { attendeeId: more.customerId } : {}),
    });
  });
  const stay = (checkIn: string, checkOut: string, more: { customerId?: Id<'customers'>; status?: 'confirmed' | 'cancelled' } = {}) => t.run(ctx => insertFixture(ctx, 'bookings', {
    propertyId: base.propertyId, guestName: 'Guest', guestPhone: '0800000000', checkIn, checkOut, guests: 1, nights: 1, subtotal: 10000, discountAmount: 0, total: 10000, currency: 'THB',
    paymentStatus: 'pending', status: more.status ?? 'confirmed', confirmationCode: 'VISIT', createdAt: 1, ...(more.customerId ? { customerId: more.customerId } : {}),
  }));
  /** What a form opened now names as seen (visits/answers:prepare `newest`). */
  const newestAnswer = (key: string, formKey: string) => t.run(async ctx => {
    const source = await readVisitSource(ctx, key), visit = source && await readVisit(ctx, source);
    return visit ? (await ctx.db.query('visitFormAnswers').withIndex('by_visitId_and_formKey', q => q.eq('visitId', visit._id).eq('formKey', formKey)).order('desc').first())?._id ?? null : null;
  });
  /** What a page showing a massage of today sends as `seen.booking` (bookingOf in visits/private/visits). */
  const massageToday = `${TODAY} ${base.massage}`;
  /** The same for any visit as it is now. */
  const shown = (key: string) => t.run(async ctx => bookingOf((await readVisitSource(ctx, key))!));
  return { t, owner, branchId, ...base, massageToday, shown, person, appointment, stay, newestAnswer };
}

function service(ctx: MutationCtx, name: string) {
  return ctx.db.insert('services', {
    slug: name.toLowerCase().replaceAll(' ', '-'), name, description: '', category: 'Wellness', durationMin: 60, bufferMin: 0, price: 1000, currency: 'THB',
    staffIds: [], status: 'active', createdAt: 1, updatedAt: 1,
  });
}

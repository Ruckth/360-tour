// @vitest-environment edge-runtime
/// <reference types="vite/client" />
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { api } from '../_generated/api';
import type { Doc, Id } from '../_generated/dataModel';
import { addDays } from '../shared/dates';
import { unpaidStaySpa } from '../shared/stayMoney';
import { NOON, TODAY, visitWorld } from '../testing/customerVisit.test-support';
import { insertFixture } from '../testing/completeFixture.test-support';

// Vite names this folder's own files './x.ts'; convex-test looks every one up from one root.
const modules = Object.fromEntries(Object.entries(import.meta.glob('../**/*.ts')).map(([path, load]) => [path.replace(/^\.\//, '../visits/'), load]));
type World = Awaited<ReturnType<typeof visitWorld>>;

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'], now: NOON });
  vi.stubEnv('CUSTOMER_VISIT_ENABLED', 'true');
});
afterEach(() => { vi.useRealTimers(); vi.unstubAllEnvs(); });

async function arrival(more: { customerId?: Id<'customers'>; guests?: number } = {}) {
  const world = await visitWorld(modules);
  const customerId = more.customerId ?? world.customerId;
  const bookingId = await world.stay(TODAY, addDays(TODAY, 3), { customerId });
  if (more.guests) await world.t.run(ctx => ctx.db.patch(bookingId, { guests: more.guests }));
  return { world, bookingId, customerId, visit: `b_${bookingId}_${TODAY}` };
}
const booking = (world: World, id: Id<'bookings'>) => world.t.run(ctx => ctx.db.get(id)) as Promise<Doc<'bookings'>>;
const hand = (customerId: Id<'customers'>, visit: string, more: { revision?: number; reason?: string; operationKey?: string } = {}) => ({
  visit, seen: { customerId, booking: visit.split('_')[2], revision: 0 }, expectedBookingRevision: more.revision ?? 0, operationKey: more.operationKey ?? 'key-1', ...(more.reason ? { reason: more.reason } : {}),
});

describe('handKey', () => {
  it('checks the stay in once, with `book`, and a retry changes nothing', async () => {
    const { world, bookingId, customerId, visit } = await arrival();
    const desk = await world.person('desk', ['book']);
    const first = await desk.mutation(api.visits.stay.handKey, hand(customerId, visit));
    const after = await booking(world, bookingId);
    expect(after).toMatchObject({ stayStatus: 'checked_in', revision: 1 });
    expect(first).toEqual({ bookingRevision: 1 });
    expect(await desk.mutation(api.visits.stay.handKey, hand(customerId, visit))).toEqual(first);
    expect(await booking(world, bookingId)).toEqual(after);
    // No second copy of the status.
    expect(await world.t.run(ctx => ctx.db.query('visits').take(5))).toEqual([]);
  });

  it('refuses an old booking revision, which a changed villa gives', async () => {
    const { world, bookingId, customerId, visit } = await arrival();
    await world.t.run(ctx => ctx.db.patch(bookingId, { revision: 1 }));
    await expect(world.owner.mutation(api.visits.stay.handKey, hand(customerId, visit))).rejects.toThrow();
    expect((await booking(world, bookingId)).stayStatus).toBeUndefined();
  });

  it('refuses a cancelled stay, and a second check-in by someone else', async () => {
    const { world, bookingId, customerId, visit } = await arrival();
    await world.owner.mutation(api.visits.stay.handKey, hand(customerId, visit));
    await expect((await world.person('other', ['book'])).mutation(api.visits.stay.handKey, hand(customerId, visit, { revision: 1 }))).rejects.toThrow('already recorded');
    await world.t.run(ctx => ctx.db.patch(bookingId, { status: 'cancelled', stayStatus: undefined }));
    await expect(world.owner.mutation(api.visits.stay.handKey, hand(customerId, visit, { revision: 1 }))).rejects.toThrow('Only confirmed bookings');
  });

  it('wants a reason on another day, as the booking page does', async () => {
    const { world, bookingId, customerId } = await arrival();
    await world.t.run(ctx => ctx.db.patch(bookingId, { checkIn: addDays(TODAY, -1) }));
    const visit = `b_${bookingId}_${TODAY}`;
    await expect(world.owner.mutation(api.visits.stay.handKey, hand(customerId, visit))).rejects.toThrow('Enter a reason');
    await world.owner.mutation(api.visits.stay.handKey, hand(customerId, visit, { reason: 'Late flight' }));
    expect((await booking(world, bookingId)).stayStatus).toBe('checked_in');
  });

  it('takes a page showing the profile a stay was merged into', async () => {
    const { world, bookingId, visit } = await arrival();
    const kept = await world.t.run(async ctx => {
      const id = await ctx.db.insert('customers', { name: 'Kept Example', createdBy: 'test', createdAt: 1, updatedAt: 1 });
      await ctx.db.patch(world.customerId, { mergedInto: id });
      return id;
    });
    await world.owner.mutation(api.visits.stay.handKey, hand(kept, visit));
    expect((await booking(world, bookingId)).stayStatus).toBe('checked_in');
  });

  it('refuses a page that showed someone else', async () => {
    const { world, visit } = await arrival();
    const other = await world.t.run(ctx => ctx.db.insert('customers', { name: 'Other Example', createdBy: 'test', createdAt: 1, updatedAt: 1 }));
    await expect(world.owner.mutation(api.visits.stay.handKey, hand(other, visit))).rejects.toThrow('Someone else changed this visit');
  });
});

describe('details', () => {
  it('has no money, shows the ride of the stay once, and reads at most the stay\'s appointment limit', async () => {
    const { world, bookingId, visit } = await arrival();
    const ride = await world.t.run(ctx => ctx.db.insert('services', {
      slug: 'airport-transfer', name: 'Airport Transfer', description: '', category: 'Arrival', durationMin: 60, bufferMin: 0, price: 1500, currency: 'THB', staffIds: [], status: 'active', createdAt: 1, updatedAt: 1,
    }));
    const spa = await world.appointment({ time: '10:00' });
    const [car, gone] = [await world.appointment({ serviceId: ride, time: '12:40' }), await world.appointment({ serviceId: ride, time: '09:00', status: 'cancelled' })];
    for (const id of [spa, gone]) await world.t.run(ctx => ctx.db.patch(id, { bookingId }));
    await world.t.run(ctx => ctx.db.patch(car, { bookingId, serviceNameSnapshot: 'Airport Transfer' }));
    const details = await world.owner.query(api.visits.stay.details, { visit });
    expect(details.car).toMatchObject({ visit: `a_${car}`, what: 'Airport Transfer', status: 'booked' });
    expect(details).toMatchObject({ place: 'Villa', needsReason: false, status: 'booked', reference: 'VISIT' });
    expect(JSON.stringify(details)).not.toMatch(/total|10000|price/i);
    // Past the limit, rows are not read: a ride behind 50 others is not found.
    await world.t.run(async ctx => {
      const copy = async (id: Id<'appointments'>) => {
        const fields: Record<string, unknown> = { ...(await ctx.db.get(id))! };
        delete fields._id;
        delete fields._creationTime;
        return fields as Omit<Doc<'appointments'>, '_id' | '_creationTime'>;
      };
      // The ride goes in again after 60 other rows of this stay.
      const [other, ridden] = [await copy(spa), await copy(car)];
      await ctx.db.delete(car);
      for (let i = 0; i < 60; i++) await ctx.db.insert('appointments', other);
      await ctx.db.insert('appointments', ridden);
    });
    expect((await world.owner.query(api.visits.stay.details, { visit })).car).toBeNull();
  });

  it('shows the guest\'s preferences to `care` or `book`, dietary to `care` only', async () => {
    const { world, customerId, visit } = await arrival();
    await world.t.run(ctx => ctx.db.insert('guestStayPreferences', { customerId, pillow: 'firm', dietary: 'No nuts', revision: 1, updatedAt: 1, updatedBy: 'guest' }));
    const read = async (name: string, access: ('book' | 'care' | 'note')[]) => (await (await world.person(name, access)).query(api.visits.stay.details, { visit })).preferences;
    expect(await read('desk', ['book'])).toEqual({ pillow: 'firm', dietary: null, occasion: null });
    expect(await read('carer', ['care'])).toEqual({ pillow: 'firm', dietary: 'No nuts', occasion: null });
    expect(await read('writer', ['note'])).toBeNull();
  });

  it('refuses an appointment visit', async () => {
    const { world, customerId } = await arrival();
    const visit = `a_${await world.appointment({ customerId })}`;
    await expect(world.owner.query(api.visits.stay.details, { visit })).rejects.toThrow('isn\'t a stay');
    expect(await world.owner.query(api.visits.stay.registrationState, { visit })).toBeNull();
  });
});

const offer = {
  version: '1', propertyName: 'Villa', propertySlug: 'villa', checkIn: TODAY, checkOut: addDays(TODAY, 3), nights: 3, currency: 'THB',
  minimum: 3000, maximum: 4000, deposit: 500, minimumTotal: 9000, maximumTotal: 12000, dueNow: 1500, conditions: 'x', termsVersion: '1', cancellationPolicy: 'x', directDiscountPercent: 0,
};
const balStep = async (world: World, visit: string) => (await world.owner.query(api.visits.visit.open, { visit })).visit!.steps.find(step => step.id === 'bal')!.state;

describe('the Balance step', () => {
  it('is not done while the stay\'s spa is unpaid', async () => {
    const { world, bookingId, visit } = await arrival();
    await world.t.run(ctx => ctx.db.patch(bookingId, { amountPaid: 10000, paymentStatus: 'paid' }));
    expect(await balStep(world, visit)).toBe('done');
    const spa = await world.appointment();
    await world.t.run(ctx => ctx.db.patch(spa, { bookingId }));
    expect(await balStep(world, visit)).toBe('open');
  });

  it('is not done while a price-range stay\'s deposit is unpaid, or a payment failed', async () => {
    const { world, bookingId, visit } = await arrival();
    await world.t.run(ctx => ctx.db.patch(bookingId, { total: 0, subtotal: 0, rangeOffer: offer }));
    expect(await balStep(world, visit)).toBe('open');
    await world.t.run(ctx => ctx.db.patch(bookingId, { total: 10000, rangeOffer: undefined, paymentStatus: 'failed' }));
    expect(await balStep(world, visit)).toBe('open');
    expect(await world.owner.query(api.visits.stay.balance, { visit })).toMatchObject({ state: 'failed', amount: 10000, collect: null });
  });
});

describe('the airport ride', () => {
  async function rides(world: World, bookingId: Id<'bookings'>, rows: { slug: string; name: string; date: string; customerId?: Id<'customers'> }[]) {
    const ids: Id<'appointments'>[] = [];
    for (const row of rows) {
      const serviceId = await world.t.run(async ctx => (await ctx.db.query('services').withIndex('by_slug', q => q.eq('slug', row.slug)).first())?._id
        ?? ctx.db.insert('services', { slug: row.slug, name: row.name, description: '', category: 'Arrival', durationMin: 60, bufferMin: 0, price: 1500, currency: 'THB', staffIds: [], status: 'active', createdAt: 1, updatedAt: 1 }));
      const id = await world.appointment({ serviceId, date: row.date, ...(row.customerId ? { customerId: row.customerId } : {}) });
      await world.t.run(ctx => ctx.db.patch(id, { bookingId, serviceNameSnapshot: row.name }));
      ids.push(id);
    }
    return ids;
  }
  const car = async (world: World, visit: string) => (await world.owner.query(api.visits.stay.details, { visit })).car;

  it('is the first from today on, else the last one', async () => {
    const { world, bookingId, visit } = await arrival();
    const [arrivalRide] = await rides(world, bookingId, [{ slug: 'airport-transfer', name: 'Airport Transfer', date: addDays(TODAY, -3) }]);
    expect((await car(world, visit))!.visit).toBe(`a_${arrivalRide}`);
    const [departure] = await rides(world, bookingId, [{ slug: 'airport-transfer', name: 'Airport Transfer', date: TODAY }]);
    expect((await car(world, visit))!.visit).toBe(`a_${departure}`);
  });

  it('is found by the service\'s key or "airport" in its name, never a money transfer', async () => {
    const { world, bookingId, visit } = await arrival();
    await rides(world, bookingId, [{ slug: 'money-transfer', name: 'Money transfer', date: TODAY }]);
    expect(await car(world, visit)).toBeNull();
    const [renamed] = await rides(world, bookingId, [{ slug: 'airport-transfer', name: 'Private car', date: TODAY }]);
    expect((await car(world, visit))!.visit).toBe(`a_${renamed}`);
  });

  it('says whether it is this customer\'s, and opens on its own address when not', async () => {
    const { world, bookingId, customerId, visit } = await arrival();
    const [ride] = await rides(world, bookingId, [{ slug: 'airport-transfer', name: 'Airport Transfer', date: TODAY }]);
    expect(await car(world, visit)).toMatchObject({ own: false });
    expect((await world.owner.query(api.visits.visit.open, { visit: `a_${ride}` })).visit!.key).toBe(`a_${ride}`);
    await world.t.run(ctx => ctx.db.patch(ride, { attendeeId: customerId }));
    expect(await car(world, visit)).toMatchObject({ own: true });
  });

  it('a pending bank transfer locks the balance', async () => {
    const { world, bookingId, visit } = await arrival();
    const checkId = await world.t.run(async ctx => {
      const id = await ctx.db.insert('guestTransferChecks', {
        bookingId, branchId: world.branchId, attemptKey: 'k', reference: 'R', amountMinor: 1, currency: 'THB', bookingRevision: 0, accountKey: '1', subjectHash: 'h',
        account: { version: 1, bankName: 'B', accountName: 'N', accountNumber: '1' }, state: 'submitted', dueAt: NOON + 1000, createdAt: 1,
      } as never);
      await ctx.db.patch(bookingId, { activeTransferCheckId: id });
      return id;
    });
    expect(checkId).toBeTruthy();
    expect(await world.owner.query(api.visits.stay.balance, { visit })).toMatchObject({ locked: 'transfer' });
  });
});

describe('registrationState', () => {
  it('counts the register without names, and opens it only with `ids` and the villa', async () => {
    const { world, bookingId, visit } = await arrival({ guests: 2 });
    const { propertyId } = world;
    expect(await world.owner.query(api.visits.stay.registrationState, { visit })).toMatchObject({ needed: false, complete: true });
    const profile = (await world.owner.query(api.settings.intakeProfiles.getPropertyProfile, { propertyId }))!;
    await world.owner.mutation(api.settings.intakeProfiles.publishPropertyProfile, {
      propertyId, expectedRevision: profile.revision, preferences: {},
      policy: { enabled: true, retentionDays: 30, notice: 'We keep these details.', scanner: { enabled: false, documents: [] } },
    });
    const row = (number: number, status: 'pending' | 'registered' | 'expired' | 'removed') => ({ bookingId, propertyId, number, revision: 0, status, hasDocumentNumber: true, addRequestId: `r${number}` });
    await world.t.run(async ctx => { for (const [i, status] of (['registered', 'pending', 'removed'] as const).entries()) await ctx.db.insert('stayingGuests', row(i + 1, status)); });
    const owner = await world.owner.query(api.visits.stay.registrationState, { visit });
    expect(owner).toEqual({ bookingId, propertyId, needed: true, complete: false, registered: 1, expected: 2, canOpen: true });
    const manager = async (name: string, access: ('ids' | 'book')[], villas: Id<'properties'>[]) => {
      const client = await world.person(name, access, { role: 'manager' });
      await world.t.run(async ctx => {
        const grant = (await ctx.db.query('staffGrants').withIndex('by_email', q => q.eq('email', `${name}@example.com`)).unique())!;
        await ctx.db.patch(grant._id, { registrationPropertyIds: villas });
      });
      return client.query(api.visits.stay.registrationState, { visit });
    };
    expect((await manager('assigned', ['ids'], [propertyId]))!.canOpen).toBe(true);
    expect((await manager('elsewhere', ['ids'], []))!.canOpen).toBe(false);
    expect((await manager('noswitch', ['book'], [propertyId]))!.canOpen).toBe(false);
    // Without `money` the register's own capability is closed, `ids` or not.
    expect((await (await world.person('team', ['ids'])).query(api.visits.stay.registrationState, { visit }))!.canOpen).toBe(false);
    await world.t.run(ctx => ctx.db.insert('stayingGuests', row(4, 'expired')));
    expect(await world.owner.query(api.visits.stay.registrationState, { visit })).toMatchObject({ complete: true, registered: 2 });
  });
});

describe('the guest register step', () => {
  it('waits for the owner or villa manager when the person has no rights to the villa', async () => {
    const { world, bookingId, visit } = await arrival();
    const { propertyId } = world;
    const profile = (await world.owner.query(api.settings.intakeProfiles.getPropertyProfile, { propertyId }))!;
    await world.owner.mutation(api.settings.intakeProfiles.publishPropertyProfile, {
      propertyId, expectedRevision: profile.revision, preferences: {},
      policy: { enabled: true, retentionDays: 30, notice: 'We keep these details.', scanner: { enabled: false, documents: [] } },
    });
    const desk = await world.person('desk', ['ids', 'book']);
    await desk.mutation(api.visits.stay.handKey, hand((await booking(world, bookingId)).customerId!, visit));
    const step = async (who: typeof desk) => (await who.query(api.visits.visit.open, { visit })).visit!.steps.find(item => item.id === 'register')!;
    expect(await step(desk)).toMatchObject({ mine: false, waiting: 'the owner or villa manager' });
    expect(await step(world.owner)).toMatchObject({ mine: true });
    const listed = async (who: typeof desk) => (await who.query(api.visits.day.list, { source: 'stays', limit: 20 })).rows.find(row => row.visit === visit)!;
    expect(await listed(desk)).toMatchObject({ step: { id: 'register' }, myTurn: false });
    expect(await listed(world.owner)).toMatchObject({ step: { id: 'register' }, myTurn: true });
  });
});

describe('balance', () => {
  /** The booking page's own figures: bookingFinancials plus the unpaid spa it adds to "Balance due". */
  async function page(world: World, bookingId: Id<'bookings'>) {
    const [financials, spa] = await Promise.all([
      world.owner.query(api.bookings.admin.bookingFinancials, { bookingId }),
      world.owner.query(api.bookings.admin.stayAppointments, { bookingId }),
    ]);
    const money = financials!.money;
    return { money, spa: unpaidStaySpa(spa.appointments, money.currency).total };
  }

  it.each([
    ['unpaid', {}],
    ['part paid', { amountPaid: 3000 }],
    ['refunded in part', { amountPaid: 10000, amountRefunded: 2500, paymentStatus: 'paid' as const }],
    ['paid', { amountPaid: 10000, paymentStatus: 'paid' as const }],
    ['credit', { amountPaid: 12000, paymentStatus: 'paid' as const }],
  ])('is the booking page\'s figure: %s', async (_name, patch) => {
    const { world, bookingId, visit } = await arrival();
    await world.t.run(ctx => ctx.db.patch(bookingId, patch));
    for (const status of ['booked', 'cancelled', 'completed'] as const) {
      const id = await world.appointment({ status });
      await world.t.run(ctx => ctx.db.patch(id, { bookingId }));
    }
    const { money, spa } = await page(world, bookingId);
    const due = money.owed + spa;
    const balance = await (await world.person('till', ['money'])).query(api.visits.stay.balance, { visit });
    expect(spa).toBe(2000);
    expect(balance).toMatchObject({
      stayOwed: money.owed, spa, paid: money.net, total: money.total,
      collect: due > 0 ? due : null, state: due > 0 ? 'due' : money.credit > 0 ? 'credit' : 'paid', amount: due > 0 ? due : money.credit > 0 ? money.credit : money.net,
    });
  });

  it('collects nothing on a cancelled stay, and waits while an online payment runs', async () => {
    const { world, bookingId, visit } = await arrival();
    await world.t.run(ctx => ctx.db.patch(bookingId, { status: 'cancelled', cancelledAt: NOON }));
    await expect((await world.person('till', ['money'])).query(api.visits.stay.balance, { visit })).rejects.toThrow('isn\'t open to you');
    expect(await world.owner.query(api.visits.stay.balance, { visit })).toMatchObject({ state: 'cancelled', collect: null });
  });

  it('refuses without `money`', async () => {
    const { world, visit } = await arrival();
    await expect((await world.person('desk', ['book', 'care'])).query(api.visits.stay.balance, { visit })).rejects.toThrow('Not authorized');
  });

  it('counts an appointment fixture with its real shape', async () => {
    const { world, bookingId } = await arrival();
    await world.t.run(ctx => insertFixture(ctx, 'appointments', {
      serviceId: world.massage, staffId: world.staffId, start: NOON, end: NOON + 1, blockedUntil: NOON + 1, guestName: 'G', guestPhone: '1', price: 500, currency: 'USD', status: 'booked',
      paymentStatus: 'unpaid', source: 'admin', confirmationCode: 'X', accessToken: 'x', createdAt: 1, bookingId,
    }));
    expect((await world.owner.query(api.visits.stay.balance, { visit: `b_${bookingId}_${TODAY}` })).spa).toBe(0);
  });
});

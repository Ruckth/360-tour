// @vitest-environment node
/// <reference types="vite/client" />
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { api } from './_generated/api';
import type { Doc, Id } from './_generated/dataModel';
import { insertOrder } from './pos/private/orderLinks';
import { NOON, TODAY, visitWorld } from './testing/customerVisit.test-support';
import { insertFixture } from './testing/completeFixture.test-support';
import { takePayment } from './testing/takePayment.test-support';

/** Who owes an extra and whose stay it is for are two questions: an add-on linked to a stay is always listed there, whoever pays. */
const modules = import.meta.glob('./**/*.ts'), commands = api.pos.commands;
beforeEach(() => { vi.stubEnv('CUSTOMER_VISIT_ENABLED', 'true'); vi.useFakeTimers({ toFake: ['Date'], now: NOON }); });
afterEach(() => { vi.useRealTimers(); vi.unstubAllEnvs(); });

async function world() {
  const s = await visitWorld(modules);
  const breakfast = await s.t.run(ctx => ctx.db.insert('stayAddOns', { name: 'Breakfast', description: '', price: 25050, currency: 'THB', chargeUnit: 'per_guest_per_morning', vatProfile: 'standard', noticeHours: 24, limit: { kind: 'none' }, propertyScope: 'all', propertyIds: [], requiresConfirmation: false, questionPreferences: {}, status: 'active', revision: 1, createdAt: 1, updatedAt: 1 }));
  const other = await s.t.run(ctx => ctx.db.insert('customers', { name: 'Example Partner', createdBy: 't', createdAt: 1, updatedAt: 1 }));
  const detail = async (bookingId: Id<'bookings'>) => (await s.owner.query(api.bookings.admin.getForAdmin, { bookingId }))!;
  const today = async () => (await s.owner.query(api.bookings.admin.listForAdmin, { from: TODAY, to: '2026-11-11', bookingsOnly: true, includeRecordedStays: true }));
  const order = async (orderId: Id<'orders'>) => (await s.owner.query(api.pos.orders.getOrder, { orderId }))!;
  const pay = async (orderId: Id<'orders'>, n = 1) => { const { totals, order: o } = await order(orderId); const c = o.customerId ? await s.t.run(ctx => ctx.db.get(o.customerId!)) : null; await takePayment(s.owner, { orderId, idempotencyKey: `third-review-pay-${n}`, expectedDue: totals.due, expectedRevision: o.revision!, expectedCustomerRevision: c ? c.revision ?? 0 : undefined, tenders: [{ method: 'cash', amount: totals.due }] }); };
  return { ...s, breakfast, other, detail, today, order, pay };
}

describe('breakfast sold with "Link to a stay"', () => {
  for (const who of ['the guest', 'nobody', 'a partner with a profile of their own', 'the guest, on a stay with no profile'] as const) it(`paid by ${who}: named on the stay and on Today before it is paid`, async () => {
    const s = await world();
    const stay = await s.stay(TODAY, '2026-11-12', who.endsWith('no profile') ? {} : { customerId: s.customerId });
    const payer = who === 'nobody' ? undefined : who.startsWith('a partner') ? s.other : s.customerId;
    const { orderId } = await s.owner.mutation(commands.addItem.addItem, { ...(payer ? { customerId: payer } : {}), item: { kind: 'stay_addon', stayAddOnId: s.breakfast, qty: 2, note: 'No nuts', tripBookingId: stay } });
    const names = async () => [(await s.detail(stay)).extras.map(e => e.name), (await s.today()).bookings.find(b => b._id === stay)!.extras!.map(e => e.name)];
    const before = await names();
    await s.pay(orderId);
    expect({ before, after: await names() }).toEqual({ before: [['Breakfast'], ['Breakfast']], after: [['Breakfast'], ['Breakfast']] });
  });
  it('paid by a partner: says who pays, without an amount, and is not in the balance', async () => {
    const s = await world(), stay = await s.stay(TODAY, '2026-11-12', { customerId: s.customerId });
    const { orderId } = await s.owner.mutation(commands.addItem.addItem, { customerId: s.other, item: { kind: 'stay_addon', stayAddOnId: s.breakfast, qty: 2, note: 'No nuts', tripBookingId: stay } });
    const view = await s.detail(stay), row = (await s.today()).bookings.find(b => b._id === stay)!;
    expect(view).toMatchObject({ extrasDue: 0, extrasApart: 0, extrasForOthers: [], extras: [{ qty: 2, note: 'No nuts', paid: false, elsewhere: 'payer', payer: 'Example Partner' }] });
    expect(view.extras[0].amount).toBeUndefined();
    expect([row.extras, row.extrasDue]).toEqual([view.extras, 0]);
    // The name is another guest's: only for whoever may see guests.
    const desk = await s.person('desk', ['bookings', 'money'], { role: 'manager' });
    const seen = [await desk.query(api.bookings.admin.getForAdmin, { bookingId: stay }), (await desk.query(api.bookings.admin.listForAdmin, { from: TODAY, to: '2026-11-11', bookingsOnly: true, includeRecordedStays: true })).bookings[0]];
    for (const { extras } of seen as { extras: object[] }[]) { expect(extras).toMatchObject([{ name: 'Breakfast', elsewhere: 'payer' }]); expect(JSON.stringify(extras)).not.toMatch(/Partner|nuts/); }
    // Someone who opens only today's guests reads the note of this one, and no name of a payer who isn't here today.
    const todayOnly = await s.person('today-only', ['bookings', 'money', 'book'], { role: 'manager' });
    const [mine] = (await todayOnly.query(api.bookings.admin.getForAdmin, { bookingId: stay }))!.extras;
    expect(mine).toMatchObject({ note: 'No nuts', elsewhere: 'payer' });
    expect(mine).not.toHaveProperty('payer');
    await s.pay(orderId);
    expect((await s.detail(stay)).extras).toMatchObject([{ paid: true, payer: 'Example Partner', amount: 50100 }]);
    // Nothing more comes to a cancelled stay; what was paid for it stays.
    await s.t.run(ctx => ctx.db.patch(stay, { status: 'cancelled' }));
    await s.t.run(ctx => ctx.db.patch(orderId, { status: 'draft' }));
    expect((await s.detail(stay)).extras).toEqual([]);
  });
  it('on a stay with no profile: owed by it when the guest is on the bill, by a friend with a stay of their own otherwise', async () => {
    const s = await world(), stay = await s.stay(TODAY, '2026-11-12'), friend = await s.stay(TODAY, '2026-11-12', { customerId: s.other });
    const { orderId } = await s.owner.mutation(commands.addItem.addItem, { customerId: s.customerId, item: { kind: 'stay_addon', stayAddOnId: s.breakfast, qty: 2, tripBookingId: stay } });
    expect(await s.detail(stay)).toMatchObject({ extrasDue: 50100, extras: [{ amount: 50100, paid: false }] });
    expect((await s.detail(stay)).extras[0]).not.toHaveProperty('payer');
    // The name on the bill is the guest's own: nothing to say. Another one, their company say, is named: it may be who pays.
    const guest = (await s.t.run(ctx => ctx.db.get(s.customerId)))!.name;
    await s.t.run(ctx => ctx.db.patch(stay, { guestName: ` ${guest.toUpperCase()}` }));
    expect((await s.detail(stay)).extras[0]).not.toHaveProperty('onBill');
    await s.t.run(ctx => ctx.db.patch(orderId, { customerId: s.other }));
    expect(await s.detail(stay)).toMatchObject({ extrasDue: 50100, extras: [{ amount: 50100, onBill: 'Example Partner' }] });
    await s.t.run(ctx => ctx.db.patch(orderId, { bookingId: friend, implicitSourceLink: true }));
    expect(await s.detail(stay)).toMatchObject({ extrasDue: 0, extras: [{ elsewhere: 'stay', payer: 'Example Partner' }] });
    expect(await s.detail(friend)).toMatchObject({ extrasDue: 50100, extras: [], extrasForOthers: [{ orderId, amount: 50100 }] });
  });
  it('a new guest whose stay has no profile leaves with their own breakfast unpaid: check-out says so', async () => {
    const s = await world(), stay = await s.stay('2026-11-08', TODAY);
    await s.t.run(ctx => ctx.db.patch(stay, { amountPaid: 10000, paymentStatus: 'paid', stayStatus: 'checked_in' }));
    await s.owner.mutation(commands.addItem.addItem, { customerId: s.customerId, item: { kind: 'stay_addon', stayAddOnId: s.breakfast, qty: 2, tripBookingId: stay } });
    const view = await s.detail(stay);
    const out = await s.owner.mutation(api.bookings.commands.updateBooking.recordStayStatus, { bookingId: stay, expectedRevision: view.revision ?? 0, status: 'checked_out' }).then(() => 'left without a word', e => JSON.stringify((e as { data?: unknown }).data ?? String(e)));
    expect(out).toContain('balance_due');
  });
});

it('a stay with 51 paid bills still says what its open bill asks, or says that it does not know', async () => {
  const s = await world(), stay = await s.stay('2026-09-01', TODAY, { customerId: s.customerId });
  await s.t.run(async ctx => {
    await ctx.db.patch(stay, { amountPaid: 10000, paymentStatus: 'paid', stayStatus: 'checked_in' });
    for (let i = 0; i < 51; i++) await insertFixture(ctx, 'orders', { orderNumber: 100 + i, status: 'paid', hasItems: true, itemCount: 1, total: 1, currency: 'THB', revision: 1, createdBy: 't', createdAt: 1, updatedAt: 1, tripBookingId: stay });
  });
  await s.owner.mutation(commands.addItem.addItem, { item: { kind: 'stay_addon', stayAddOnId: s.breakfast, qty: 2, tripBookingId: stay } });
  const view = await s.detail(stay);
  const out = await s.owner.mutation(api.bookings.commands.updateBooking.recordStayStatus, { bookingId: stay, expectedRevision: view.revision ?? 0, status: 'checked_out' }).then(() => 'left without a word', e => JSON.stringify((e as { data?: unknown }).data ?? String(e)));
  // The balance is right and only the paid list is cut, so nothing holds up a payment.
  expect(view.dueComplete).toBe(true);
  expect({ extrasDue: view.extrasDue, complete: view.spaComplete, out }).toEqual({ extrasDue: 50100, complete: false, out: expect.stringContaining('balance_due') });
});

it('an older own bill with extras beside a newer empty one: Take payment opens the one Balance due counted', async () => {
  const s = await world(), stay = await s.stay(TODAY, '2026-11-12', { customerId: s.customerId });
  const [old, empty] = await s.t.run(async ctx => {
    await ctx.db.patch(stay, { amountPaid: 10000, paymentStatus: 'paid', stayStatus: 'checked_in' });
    return [(await insertOrder(ctx, 't', { bookingId: stay }))._id, (await insertOrder(ctx, 't', { bookingId: stay }))._id];
  });
  await s.owner.mutation(commands.addItem.addItem, { orderId: old, item: { kind: 'extra', name: 'Flowers', price: 9999 } });
  const view = await s.detail(stay), opened = await s.owner.mutation(commands.openStayCheckout.openStayCheckout, { bookingId: stay });
  expect({ due: view.extrasDue - view.extrasApart, opened: opened.orderId === old ? 'the bill' : opened.orderId === empty ? 'an empty bill' : 'other' }).toEqual({ due: 9999, opened: 'the bill' });
});

it('two bills of one guest with two stays: the breakfast goes to the stay it names', async () => {
  const s = await world(), first = await s.stay(TODAY, '2026-11-12', { customerId: s.customerId }), later = await s.stay('2026-11-20', '2026-11-22', { customerId: s.customerId });
  const visit = await s.appointment({ customerId: s.customerId, status: 'completed' });
  await s.t.run(async ctx => { await ctx.db.patch(visit, { bookingId: first }); for (const id of [first, later]) await ctx.db.patch(id, { amountPaid: 10000, paymentStatus: 'paid' }); });
  const { orderId } = await s.owner.mutation(commands.attach.attach, { customerId: s.customerId, appointmentId: visit });
  await s.owner.mutation(commands.addItem.addItem, { orderId, item: { kind: 'stay_addon', stayAddOnId: s.breakfast, qty: 4, tripBookingId: later } });
  const names = async () => [(await s.detail(first)).extras.length, (await s.detail(later)).extras.length];
  const before = await names(); await s.pay(orderId);
  expect({ before, after: await names() }).toEqual({ before: [0, 1], after: [0, 1] });
});

it('two bills of one guest with two stays: the stay that owes the other one\'s breakfast has it as a sum, so its list adds up', async () => {
  const s = await world(), first = await s.stay(TODAY, '2026-11-12', { customerId: s.customerId }), later = await s.stay('2026-11-20', '2026-11-22', { customerId: s.customerId });
  const orderId = await s.t.run(async ctx => (await insertOrder(ctx, 't', { bookingId: first, customerId: s.customerId }))._id);
  await s.owner.mutation(commands.addItem.addItem, { orderId, item: { kind: 'extra', name: 'Flowers', price: 9999 } });
  await s.owner.mutation(commands.addItem.addItem, { orderId, item: { kind: 'stay_addon', stayAddOnId: s.breakfast, qty: 4, note: 'No nuts', tripBookingId: later } });
  expect(await s.detail(first)).toMatchObject({ extrasDue: 9999 + 100200, extras: [{ name: 'Flowers', amount: 9999 }], extrasForOthers: [{ orderId, amount: 100200 }] });
  const view = await s.detail(later);
  expect(view).toMatchObject({ extrasDue: 0, extrasForOthers: [], extras: [{ note: 'No nuts', elsewhere: 'stay' }] });
  // Their own name says nothing about who pays.
  expect(view.extras[0]).not.toHaveProperty('payer');
});

it('a stay with more open bills than are read says so, and check-out asks even when nothing is known to be owed', async () => {
  const s = await world(), stay = await s.stay('2026-09-01', TODAY, { customerId: s.customerId });
  await s.t.run(async ctx => {
    await ctx.db.patch(stay, { amountPaid: 10000, paymentStatus: 'paid', stayStatus: 'checked_in' });
    for (let i = 0; i < 51; i++) await insertFixture(ctx, 'orders', { orderNumber: 100 + i, status: 'draft', hasItems: true, itemCount: 1, total: 0, currency: 'THB', revision: 1, createdBy: 't', createdAt: 1, updatedAt: 1, tripBookingId: stay });
  });
  const leave = (reason?: string) => s.owner.mutation(api.bookings.commands.updateBooking.recordStayStatus, { bookingId: stay, expectedRevision: 0, status: 'checked_out', ...(reason ? { reason } : {}) });
  expect(await s.detail(stay)).toMatchObject({ extrasDue: 0, dueComplete: false, spaComplete: false });
  await expect(leave()).rejects.toThrow(/more visits or open bills than can be counted/);
  await leave('Orders looked at');
});

it('a friend pays their own villa and the guest\'s breakfast: the guest\'s arrival names it', async () => {
  const s = await world(), guest = await s.stay(TODAY, '2026-11-12', { customerId: s.customerId }), friend = await s.stay(TODAY, '2026-11-12', { customerId: s.other });
  await s.t.run(async ctx => { const { _id, _creationTime, ...villa } = (await ctx.db.get(s.propertyId))!; void _id; void _creationTime; await ctx.db.patch(friend, { propertyId: await ctx.db.insert('properties', { ...villa, slug: 'other', name: 'Other villa' }) }); });
  const { orderId } = await s.owner.mutation(commands.attach.attach, { customerId: s.other, bookingId: friend });
  await s.owner.mutation(commands.addItem.addItem, { orderId, item: { kind: 'stay_addon', stayAddOnId: s.breakfast, qty: 2, note: 'Nut allergy', tripBookingId: guest } });
  const rows = async () => { const { bookings } = await s.today(); return [guest, friend].map(id => bookings.find(b => b._id === id)!.extras!.map(e => `${e.name} ${e.note}`)); };
  const before = await rows(); await s.pay(orderId);
  expect({ before, after: await rows() }).toEqual({ before: [['Breakfast Nut allergy'], []], after: [['Breakfast Nut allergy'], []] });
});

it('someone without the guest right gets no note and no flight, on the sheet and on Today', async () => {
  const s = await world(), stay = await s.stay(TODAY, '2026-11-12', { customerId: s.customerId });
  await s.owner.mutation(commands.addItem.addItem, { item: { kind: 'stay_addon', stayAddOnId: s.breakfast, qty: 1, note: 'Nut allergy', flight: 'XY 208', tripBookingId: stay } });
  for (const [list, sees] of [[['bookings', 'money'], false], [['bookings', 'money', 'book', 'openAll'], true]] as const) {
    const desk = await s.person(`desk-${sees}`, [...list], { role: 'manager' });
    const sheet = await desk.query(api.bookings.admin.getForAdmin, { bookingId: stay }), today = await desk.query(api.bookings.admin.listForAdmin, { from: TODAY, to: '2026-11-11', bookingsOnly: true, includeRecordedStays: true });
    for (const extras of [sheet!.extras, today.bookings[0].extras!]) expect(extras.map(e => [e.name, 'note' in e, 'flight' in e])).toEqual([['Breakfast', sees, sees]]);
  }
});

it('Today with the most guests it can list and three bills each stays within Convex limits, and says it is not all', async () => {
  const s = await visitWorld(modules, true);
  for (let v = 0; v < 100; v++) await s.t.run(async ctx => {
    const { _id, _creationTime, ...villa } = (await ctx.db.get(s.propertyId))!; void _id; void _creationTime;
    const propertyId = v ? await ctx.db.insert('properties', { ...villa, slug: `v${v}`, name: `Villa ${v}` }) : s.propertyId;
    const dates = [['2026-11-07', TODAY, 'checked_in'], [TODAY, '2026-11-12', undefined], ['2026-10-20', '2026-10-25', undefined]] as const;
    for (const [checkIn, checkOut, stayStatus] of dates) {
      const customerId = await ctx.db.insert('customers', { name: `G${v}`, createdBy: 't', createdAt: 1, updatedAt: 1 }), old = await ctx.db.insert('customers', { name: 'old', mergedInto: customerId, createdBy: 't', createdAt: 1, updatedAt: 1 });
      const booking: Id<'bookings'> = await insertFixture(ctx, 'bookings', { propertyId, customerId, guestName: 'G', guestPhone: '1', checkIn, checkOut, guests: 1, nights: 1, subtotal: 10000, discountAmount: 0, total: 10000, currency: 'THB', paymentStatus: 'pending', status: 'confirmed', confirmationCode: 'X', createdAt: 1, ...(stayStatus ? { stayStatus } : {}) });
      const visit = await insertFixture(ctx, 'appointments', { serviceId: s.massage, staffId: s.staffId, start: NOON, end: NOON + 3_600_000, blockedUntil: NOON + 3_600_000, guestName: 'G', guestPhone: '1', price: 1000, currency: 'THB', status: 'completed', paymentStatus: 'unpaid', source: 'admin', confirmationCode: 'V', accessToken: `v`, createdAt: 1, attendeeId: customerId, bookingId: booking });
      for (let b = 0; b < 3; b++) {
        const link: Partial<Doc<'orders'>> = b === 0 ? { bookingId: booking } : b === 1 ? { tripBookingId: booking } : { tripBookingId: booking, status: 'paid' };
        const orderId = await insertFixture(ctx, 'orders', { orderNumber: 1, status: 'draft', hasItems: true, itemCount: 1, total: 1, currency: 'THB', revision: 1, createdBy: 't', createdAt: 1, updatedAt: 1, customerId: old, ...link });
        for (let l = 0; l < 4; l++) await insertFixture(ctx, 'orderLines', { orderId, kind: 'stay_addon', name: 'Breakfast', qty: 1, unitPrice: 100, currency: 'THB', createdAt: 1 });
        if (b === 0) { await insertFixture(ctx, 'orderLines', { orderId, kind: 'booking', bookingId: booking, name: 'Villa', qty: 1, unitPrice: 10000, currency: 'THB', createdAt: 1 }); await insertFixture(ctx, 'orderLines', { orderId, kind: 'appointment', appointmentId: visit, name: 'Massage', qty: 1, unitPrice: 1000, currency: 'THB', createdAt: 1 }); }
      }
    }
  });
  const result = await s.owner.query(api.bookings.admin.listForAdmin, { from: TODAY, to: '2026-11-11', bookingsOnly: true, includeRecordedStays: true });
  expect(result.bookings.every(b => b.extrasDue === 800)).toBe(true);
  // Today's own 200 are all there; of those who should have left before, as many as there is room for.
  expect(result.bookings.filter(b => b.checkOut >= TODAY)).toHaveLength(200);
  expect(result.complete).toBe(false);
}, 120_000);

it('a one-night guest who comes after midnight still has their breakfast on Today', async () => {
  const s = await world(), stay = await s.stay('2026-11-09', TODAY, { customerId: s.customerId });
  await s.owner.mutation(commands.addItem.addItem, { item: { kind: 'stay_addon', stayAddOnId: s.breakfast, qty: 2, tripBookingId: stay } });
  const listed = async () => (await s.today()).bookings.find(b => b._id === stay)!.extras?.map(e => e.name);
  vi.setSystemTime(new Date(`${TODAY}T01:00:00+07:00`));
  expect(await listed()).toEqual(['Breakfast']);
  // From 06:00 they are among those leaving, whose extras are on the stay.
  vi.setSystemTime(new Date(`${TODAY}T10:00:00+07:00`));
  expect(await listed()).toBeUndefined();
});

it('Today works out the money of today\'s guests before that of those who left in the week it asks for', async () => {
  const s = await world(), left = await s.stay('2026-11-04', '2026-11-06'), here = await s.stay('2026-11-08', '2026-11-12'), arriving = await s.stay(TODAY, '2026-11-12');
  await s.t.run(async ctx => { await ctx.db.patch(left, { stayStatus: 'checked_out' }); await ctx.db.patch(here, { stayStatus: 'checked_in' }); });
  const { bookings } = await s.owner.query(api.bookings.admin.listForAdmin, { from: '2026-11-03', to: '2026-11-11', bookingsOnly: true, includeRecordedStays: true });
  // They come in the order they were worked out, so when the reads run out it is the ones who left who stay uncounted.
  expect(bookings.map(row => row._id).filter(id => [left, here, arriving].includes(id)).at(-1)).toBe(left);
});

// @vitest-environment edge-runtime
/// <reference types="vite/client" />
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { api } from '../_generated/api';
import type { Id } from '../_generated/dataModel';
import type { DeskSwitches } from '../shared/customerPermissions';
import { NOON, TODAY, visitWorld } from '../testing/customerVisit.test-support';

/**
 * "No till", "Bookings and check-in" and "Approve refunds and discounts": switches on one person in Team, never a
 * role. They count with the customer visit page off, as it is on live, and nobody's access changes until an owner
 * switches one. Who may do what on every function: tests/unit/staff-rights.answers.txt.
 */
const modules = Object.fromEntries(Object.entries(import.meta.glob('../**/*.ts')).map(([path, load]) => [path.replace(/^\.\//, '../auth/'), load]));
vi.setConfig({ testTimeout: 20_000 });
type World = Awaited<ReturnType<typeof visitWorld>>;
type Client = World['owner'];
beforeEach(() => { vi.useFakeTimers({ toFake: ['Date'], now: NOON }); vi.stubEnv('CUSTOMER_VISIT_ENABLED', ''); });
afterEach(() => { vi.useRealTimers(); vi.unstubAllEnvs(); });

const access = (client: Client) => client.query(api.auth.staffAccess.myAccess, {});
const inTeam = async (world: World, name: string) => (await world.owner.query(api.auth.staffAccess.listPeople, {})).find(person => person.email === `${name}@example.com`)!;
async function set(world: World, name: string, desk: DeskSwitches, more: { role?: 'manager' | 'cashier'; confirmTill?: boolean } = {}) {
  const { staffGrant } = await inTeam(world, name);
  return world.owner.mutation(api.auth.staffAccess.setGrant, {
    email: `${name}@example.com`, role: more.role ?? staffGrant!.role as 'manager' | 'cashier', branchIds: [world.branchId], desk, expectedGrant: { id: staffGrant!.id, revision: staffGrant!.revision },
    ...(more.confirmTill ? { confirmTill: true } : {}),
  });
}
const stored = (world: World, name: string) => world.t.run(async ctx => (await ctx.db.query('staffGrants').collect()).find(row => row.email === `${name}@example.com`)?.customerAccess ?? null);

describe('the desk switches', () => {
  it('leave everybody with what they have until an owner switches one', async () => {
    const world = await visitWorld(modules), manager = await world.person('manager', undefined, { role: 'manager' }), cashier = await world.person('cashier');
    expect((await access(manager)).capabilities).toMatchObject({ checkout: true, operations: true, bookings: true, approve: true });
    expect((await access(cashier)).capabilities).toMatchObject({ checkout: true, operations: false, bookings: false, approve: false });
    expect((await inTeam(world, 'manager')).desk).toEqual({ noTill: false, bookings: true, approve: true });
    expect((await inTeam(world, 'cashier')).desk).toEqual({ noTill: false, bookings: false, approve: false });
    // Saying what is already so stores nothing.
    await set(world, 'manager', { noTill: false, bookings: true, approve: true });
    expect(await stored(world, 'manager')).toBeNull();
  });

  it('give and take each right alone', async () => {
    const world = await visitWorld(modules), manager = await world.person('manager', undefined, { role: 'manager' }), cashier = await world.person('cashier');
    await set(world, 'cashier', { noTill: false, bookings: true, approve: false });
    expect((await access(cashier)).capabilities).toMatchObject({ checkout: true, operations: false, bookings: true, approve: false });
    await set(world, 'manager', { noTill: false, bookings: true, approve: false });
    expect((await access(manager)).capabilities).toMatchObject({ operations: true, bookings: true, approve: false });
    await set(world, 'manager', { noTill: false, bookings: false, approve: true });
    expect((await access(manager)).capabilities).toMatchObject({ operations: true, bookings: false, approve: true });
    expect((await access(world.owner)).capabilities).toMatchObject({ bookings: true, approve: true });
  });

  it('let the front desk book and cancel, and refuse the parts that give money back or change a price', async () => {
    const world = await visitWorld(modules), desk = await world.person('desk', ['today', 'bookings']), bookingId = await world.stay('2026-12-28', '2026-12-29');
    const expectedRevision = (await world.t.run(ctx => ctx.db.get(bookingId)))!.revision ?? 0, need = 'need someone who approves them';
    const book = (more: object) => desk.mutation(api.bookings.commands.createBooking.createBooking, { propertySlug: 'villa', guestName: 'New Guest', guestPhone: '0800000001', checkIn: '2027-01-10', checkOut: '2027-01-12', guests: 1, confirmed: true, ...more });
    await expect(book({ priceOverride: { total: 1, reason: 'Friend' } })).rejects.toThrow(need);
    expect(await book({})).toBeTruthy();
    // Dropping a price somebody agreed with the guest changes it as much as setting one.
    const moved = await world.stay('2027-01-03', '2027-01-04'), edit = (priceOverride: null) => desk.mutation(api.bookings.commands.editBooking.editBooking, {
      bookingId: moved, propertyId: world.propertyId, checkIn: '2027-01-03', checkOut: '2027-01-04', guests: 1, guestName: 'New Guest', guestPhone: '0800000001', expectedRevision, priceOverride,
    });
    await world.t.run(ctx => ctx.db.patch(moved, { priceOverride: { quotedTotal: 2, total: 1, reason: 'Friend', by: 'owner@example.com', at: NOON } as never }));
    await expect(edit(null)).rejects.toThrow(need);
    await world.t.run(ctx => ctx.db.patch(moved, { priceOverride: undefined }));
    await edit(null);
    const cancel = (more: object) => desk.mutation(api.bookings.commands.cancelStay.cancelStay, { bookingId, expectedRevision, reason: 'Guest asked', notifyGuest: false, ...more });
    await expect(cancel({ policyExceptionReason: 'Friend' })).rejects.toThrow(need);
    await expect(cancel({ refund: { idempotencyKey: 'refund-attempt-1', amount: 1, currency: 'THB', method: 'cash', effectiveAt: NOON, reason: 'Friend' } })).rejects.toThrow(need);
    expect(await cancel({})).toEqual({ replayed: false });
  });

  it('let the front desk record what happened to a stay, and leave a cheaper stay and money back to who approves', async () => {
    const world = await visitWorld(modules), desk = await world.person('desk', ['today', 'bookings']), manager = await world.person('manager', undefined, { role: 'manager' });
    await set(world, 'manager', { noTill: false, bookings: true, approve: false });
    const need = 'need someone who approves them', { editBooking } = api.bookings.commands.editBooking, { recordStayStatus, stillComing } = api.bookings.commands.updateBooking;
    const read = (id: Id<'bookings'>) => world.t.run(async ctx => (await ctx.db.get(id))!), revision = async (id: Id<'bookings'>) => (await read(id)).revision ?? 0;
    // In the villa since the day before yesterday, for ฿400 in all, ฿300 of it paid.
    const bookingId = await world.stay('2026-11-08', '2026-11-12');
    const paymentId = await world.t.run(async ctx => {
      await ctx.db.patch(bookingId, { stayStatus: 'checked_in', nights: 4, subtotal: 40000, total: 40000, amountPaid: 30000 });
      return ctx.db.insert('bookingPayments', { bookingId, origin: 'manual', amount: 30000, currency: 'THB', method: 'cash', effectiveAt: NOON, recordedAt: NOON, recordedBy: 'test', refunded: 0, status: 'recorded' });
    });
    const edit = async (client: Client, checkOut: string, more: object = {}) => client.mutation(editBooking, {
      bookingId, propertyId: world.propertyId, checkIn: '2026-11-08', checkOut, guests: 1, guestName: 'Guest', guestPhone: (await read(bookingId)).guestPhone, expectedRevision: await revision(bookingId), notifyGuest: false, ...more,
    });
    const refunds = [{ paymentId, method: 'cash', amount: 10000, currency: 'THB', reason: 'Left early', idempotencyKey: 'leaving-early-1' }], leavingEarly = { reason: 'Unwell' };
    for (const client of [desk, manager]) for (const more of [{ leavingEarly, refunds }, { leavingEarly }, { refunds }, {}]) await expect(edit(client, TODAY, more)).rejects.toThrow(need);
    expect(await read(bookingId)).toMatchObject({ checkOut: '2026-11-12', total: 40000, amountRefunded: 0 });
    // Before anybody arrives the dates move at the villa's own price, as always.
    const later = await world.stay('2026-12-20', '2026-12-22');
    await desk.mutation(editBooking, { bookingId: later, propertyId: world.propertyId, checkIn: '2026-12-20', checkOut: '2026-12-21', guests: 1, guestName: 'Guest', guestPhone: '0800000001', expectedRevision: await revision(later) });
    // Taking a check-in back, "Still coming" and a no-show move no money.
    await desk.mutation(recordStayStatus, { bookingId, expectedRevision: await revision(bookingId), status: 'not_checked_in', reason: 'Tapped on the wrong stay' });
    await desk.mutation(stillComing, { bookingId, expectedRevision: await revision(bookingId) });
    const cancel = async (more: object) => desk.mutation(api.bookings.commands.cancelStay.cancelStay, { bookingId, expectedRevision: await revision(bookingId), reason: 'Never came', notifyGuest: false, noShow: true, ...more });
    await expect(cancel({ refunds })).rejects.toThrow(need);
    await cancel({});
    expect(await read(bookingId)).toMatchObject({ status: 'cancelled', noShow: true, amountPaid: 30000, amountRefunded: 0 });
    // The fee is an amount typed at the till: the cashier rule of the resort decides, as for any other.
    const fee = (client: Client) => client.mutation(api.pos.commands.addStayFee.addStayFee, { bookingId, amount: 5000, idempotencyKey: 'no-show-fee-1' });
    await expect(fee(desk)).rejects.toThrow('approve this action');
    await set(world, 'desk', { noTill: false, bookings: true, approve: true });
    expect(await fee(desk)).toMatchObject({ replayed: false });
  });

  it('keep the payment when somebody who does not approve cancels a paid massage', async () => {
    const world = await visitWorld(modules), manager = await world.person('manager', undefined, { role: 'manager' }), appointmentId = await world.appointment({ customerId: world.customerId, time: '10:00' });
    const revision = async () => (await world.t.run(ctx => ctx.db.get(appointmentId)))!.revision ?? 0;
    await world.owner.mutation(api.services.commands.markAppointmentPaid.markAppointmentPaid, { appointmentId, expectedRevision: await revision(), method: 'cash', idempotencyKey: 'pay-visit-1' });
    const { payments } = await world.owner.query(api.services.admin.getAppointmentFinancials, { appointmentId });
    await set(world, 'manager', { noTill: false, bookings: true, approve: false });
    const cancel = async (more: object) => manager.mutation(api.services.commands.cancelAppointment.cancelAppointment, { appointmentId, expectedRevision: await revision(), reason: 'Unwell', ...more });
    await expect(cancel({ refunds: [{ amount: 100, currency: 'THB', method: 'cash', reason: 'Unwell', idempotencyKey: 'back-visit-1', effectiveAt: NOON, paymentId: payments[0]._id }] })).rejects.toThrow('need someone who approves them');
    await cancel({});
    expect(await world.t.run(ctx => ctx.db.get(appointmentId))).toMatchObject({ status: 'cancelled', amountPaid: 1000 });
  });

  it('take the till away with "No till", with the visit page off, and give it back only after a second yes', async () => {
    const world = await visitWorld(modules), cashier = await world.person('cashier');
    await set(world, 'cashier', { noTill: true, bookings: false, approve: false });
    expect(await access(cashier)).toMatchObject({ role: 'cashier', noTill: true, capabilities: { checkout: false, operations: false, bookings: false, approve: false } });
    await expect(cashier.query(api.pos.customers.searchCustomers, { query: 'Example' })).rejects.toThrow('Not authorized');
    await expect(set(world, 'cashier', { noTill: false, bookings: false, approve: false })).rejects.toThrow();
    await set(world, 'cashier', { noTill: false, bookings: false, approve: false }, { confirmTill: true });
    expect((await access(cashier)).capabilities).toMatchObject({ checkout: true });
    expect(await stored(world, 'cashier')).toBeNull();
  });

});

describe('a stored list (352)', () => {
  const normal = async (world: World, name: string, confirmTill = true) => {
    const { staffGrant } = await inTeam(world, name);
    return world.owner.mutation(api.auth.staffAccess.setGrant, {
      email: `${name}@example.com`, role: staffGrant!.role as 'manager' | 'cashier', branchIds: [world.branchId], expectedGrant: { id: staffGrant!.id, revision: staffGrant!.revision }, dropList: true, ...(confirmTill ? { confirmTill } : {}),
    });
  };
  it('means the same with the visit page on and off, and Team says what else it closes', async () => {
    const world = await visitWorld(modules), team = await world.person('team', ['care', 'note']), lead = await world.person('lead', ['money', 'refund', 'openAll'], { role: 'manager' });
    await world.person('desk', ['book', 'money', 'openAll']);
    await world.person('own-work', ['care', 'noTill']);
    for (const on of ['', 'true']) {
      vi.stubEnv('CUSTOMER_VISIT_ENABLED', on);
      expect((await access(team)).capabilities).toMatchObject({ checkout: false, bookings: false });
      await expect(team.query(api.pos.customers.searchCustomers, { query: 'Example' })).rejects.toThrow('Not authorized');
      await expect(lead.mutation(api.bookings.commands.createBooking.createBooking, { propertySlug: 'villa', guestName: 'New Guest', guestPhone: '0800000001', checkIn: '2027-01-10', checkOut: '2027-01-12', guests: 1, confirmed: true })).rejects.toThrow();
      expect(await Promise.all(['team', 'lead', 'desk', 'own-work'].map(async name => (await inTeam(world, name)).listCloses))).toEqual(['till', 'bookings', undefined, undefined]);
    }
  });
  it('goes with one tap of the owner, while the visit page is off: the role’s normal access, after a yes', async () => {
    const world = await visitWorld(modules), team = await world.person('team', ['care', 'note']), lead = await world.person('lead', ['money', 'refund', 'openAll', 'noApprove'], { role: 'manager' });
    await expect(normal(world, 'team', false)).rejects.toThrow('has no Checkout');
    await normal(world, 'team');
    expect(await stored(world, 'team')).toBeNull();
    expect((await access(team)).capabilities).toMatchObject({ checkout: true, operations: false, bookings: false, approve: false });
    await normal(world, 'lead', false);
    // A switch Team shows beside it stays as the owner set it.
    expect(await stored(world, 'lead')).toEqual(['today', 'noApprove']);
    expect((await access(lead)).capabilities).toMatchObject({ bookings: true, approve: false });
    expect((await inTeam(world, 'lead')).listCloses).toBeUndefined();
  });
});

describe('a therapist with "No till"', () => {
  it('sees their own work by first name and villa, and no phone, email, surname or note', async () => {
    const world = await visitWorld(modules), therapist = await world.person('therapist', ['noTill']);
    expect((await access(therapist)).therapist).toBeUndefined();
    await world.owner.mutation(api.services.intake.setFulfillmentAccount, { staffId: world.staffId, email: 'therapist@example.com' });
    expect((await access(therapist)).therapist).toBe(true);
    const stay = await world.stay('2026-12-26', '2026-12-30'), id = await world.appointment({ customerId: world.customerId });
    await world.t.run(ctx => ctx.db.patch(id, { guestName: 'Mrs. Ploy Surname', guestPhone: '0899999999', guestEmail: 'ploy@example.com', notes: 'Private words', bookingId: stay }));
    const list = await therapist.query(api.services.intake.listAssignedFulfillment, {});
    expect(list).toEqual([expect.objectContaining({ id, guest: 'Ploy', villa: 'Villa', service: expect.any(String) as string })]);
    const one = await therapist.query(api.services.intake.assignedFulfillment, { appointmentId: id });
    expect(one).toMatchObject({ guest: 'Ploy', villa: 'Villa' });
    for (const answer of [list, one]) expect(JSON.stringify(answer)).not.toMatch(/Surname|0899999999|ploy@|Private words/);
    // An erased guest has no name left to say.
    await world.t.run(ctx => ctx.db.patch(id, { guestName: 'Erased customer' }));
    expect((await therapist.query(api.services.intake.listAssignedFulfillment, {}))![0]).not.toHaveProperty('guest');
  });
});

describe('who signs in as which therapist', () => {
  it('is told to people who manage the team only, and says when that account left', async () => {
    const world = await visitWorld(modules), manager = await world.person('manager', undefined, { role: 'manager' });
    await world.person('therapist');
    expect(await world.owner.query(api.services.intake.linkedAccounts, {})).toEqual([]);
    await world.owner.mutation(api.services.intake.setFulfillmentAccount, { staffId: world.staffId, email: 'therapist@example.com' });
    expect(await world.owner.query(api.services.intake.linkedAccounts, {})).toEqual([{ staffId: world.staffId, email: 'therapist@example.com' }]);
    await expect(manager.query(api.services.intake.linkedAccounts, {})).rejects.toThrow('Not authorized');
    // The same sign-in's Marketing access counts, whatever email it was invited under; someone else's doesn't.
    const marketing = { role: 'viewer' as const, createdAt: 1, updatedAt: 1, updatedByEmail: 'owner@example.com' };
    const id = await world.t.run(async ctx => {
      const { tokenIdentifier } = (await ctx.db.query('serviceStaffIdentities').first())!;
      await ctx.db.insert('marketingGrants', { ...marketing, email: 'other@example.com', tokenIdentifier: 'issuer|other' });
      return ctx.db.insert('marketingGrants', { ...marketing, email: 'second@example.com', tokenIdentifier });
    });
    const second = { id, revision: 0, role: 'viewer', email: 'second@example.com' };
    expect(await world.owner.query(api.services.intake.linkedAccounts, {})).toEqual([{ staffId: world.staffId, email: 'therapist@example.com', marketing: second }]);
    const { staffGrant } = await inTeam(world, 'therapist');
    await world.owner.mutation(api.auth.staffAccess.setGrant, { email: 'therapist@example.com', role: null, branchIds: [] as Id<'branches'>[], expectedGrant: { id: staffGrant!.id, revision: staffGrant!.revision } });
    expect(await world.owner.query(api.services.intake.linkedAccounts, {})).toEqual([{ staffId: world.staffId, email: null, marketing: second }]);
  });
});

describe('what Team and a sign-in are told', () => {
  it('shows the stock roles somebody holds, at any branch, until the till is closed to them', async () => {
    const world = await visitWorld(modules);
    await world.person('keeper');
    const { staffGrant } = await inTeam(world, 'keeper');
    expect((await inTeam(world, 'keeper')).stockRoles).toBeUndefined();
    await world.t.run(ctx => ctx.db.insert('stockGrants', {
      branchId: world.branchId, staffGrantId: staffGrant!.id, roles: { requester: false, approver: false, buyer: true, receiver: true, lead: false }, revision: 1, changedBy: 'owner', changedAt: 1,
    }));
    expect((await inTeam(world, 'keeper')).stockRoles).toEqual(['buyer', 'receiver']);
    await set(world, 'keeper', { noTill: true, bookings: false, approve: false });
    expect((await inTeam(world, 'keeper')).stockRoles).toBeUndefined();
  });

  it('tells somebody whose invitation ran out that it did, and nobody else', async () => {
    const world = await visitWorld(modules), invited = { email: 'late@example.com', tokenIdentifier: 'issuer|late', emailVerified: true };
    await world.owner.mutation(api.auth.staffAccess.setGrant, { email: invited.email, role: 'cashier', branchIds: [world.branchId], expectedGrant: null });
    const late = world.t.withIdentity(invited);
    expect(await access(late)).toMatchObject({ role: null, pendingInvitation: { role: 'cashier' } });
    expect(await access(late)).not.toHaveProperty('invitationExpired');
    vi.setSystemTime(NOON + 60 * 86_400_000);
    expect(await access(late)).toMatchObject({ role: null, pendingInvitation: null, invitationExpired: true });
    expect(await access(world.t.withIdentity({ ...invited, email: 'nobody@example.com', tokenIdentifier: 'issuer|nobody' }))).not.toHaveProperty('invitationExpired');
  });
});

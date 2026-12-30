// @vitest-environment edge-runtime
/// <reference types="vite/client" />
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { api } from '../_generated/api';
import type { Id } from '../_generated/dataModel';
import type { DeskSwitches } from '../shared/customerPermissions';
import { NOON, visitWorld } from '../testing/customerVisit.test-support';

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
    const cancel = (more: object) => desk.mutation(api.bookings.commands.cancelStay.cancelStay, { bookingId, expectedRevision, reason: 'Guest asked', notifyGuest: false, ...more });
    await expect(cancel({ policyExceptionReason: 'Friend' })).rejects.toThrow(need);
    await expect(cancel({ refund: { idempotencyKey: 'refund-attempt-1', amount: 1, currency: 'THB', method: 'cash', effectiveAt: NOON, reason: 'Friend' } })).rejects.toThrow(need);
    expect(await cancel({})).toEqual({ replayed: false });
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

  it('keep the till open for somebody with a list while the visit page is off (352)', async () => {
    const world = await visitWorld(modules), listed = await world.person('listed', ['care', 'note']);
    expect((await access(listed)).capabilities).toMatchObject({ checkout: true });
    vi.stubEnv('CUSTOMER_VISIT_ENABLED', 'true');
    expect((await access(listed)).capabilities).toMatchObject({ checkout: false });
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
    const { staffGrant } = await inTeam(world, 'therapist');
    await world.owner.mutation(api.auth.staffAccess.setGrant, { email: 'therapist@example.com', role: null, branchIds: [] as Id<'branches'>[], expectedGrant: { id: staffGrant!.id, revision: staffGrant!.revision } });
    expect(await world.owner.query(api.services.intake.linkedAccounts, {})).toEqual([{ staffId: world.staffId, email: null }]);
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

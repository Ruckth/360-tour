// @vitest-environment edge-runtime
/// <reference types="vite/client" />
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { api } from '../_generated/api';
import type { Id } from '../_generated/dataModel';
import { CUSTOMER_PERMISSIONS, customerPermissionsFor, startingAccess, type CustomerPermission } from '../shared/customerPermissions';
import { customerLens } from '../shared/customerLens';
import { DEFAULT_CASHIER_RULES, REFUND_RULES, STAFF_INVITATION_TTL_MS, accessChanges, cashierRulesFor, staffCapabilities } from '../shared/staffTypes';
import { NOON, TODAY, visitWorld } from '../testing/customerVisit.test-support';
import { insertFixture } from '../testing/completeFixture.test-support';
import { seedTestBranch } from '../testing/staff.test-support';

// Vite names this folder's own files './x.ts'; convex-test looks every one up from one root.
const modules = Object.fromEntries(Object.entries(import.meta.glob('../**/*.ts')).map(([path, load]) => [path.replace(/^\.\//, '../auth/'), load]));
// The first call of a module loads everything it imports.
vi.setConfig({ testTimeout: 20_000 });
type World = Awaited<ReturnType<typeof visitWorld>>;
type Client = World['owner'];
beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'], now: NOON });
  vi.stubEnv('CUSTOMER_VISIT_ENABLED', 'true');
});
afterEach(() => { vi.useRealTimers(); vi.unstubAllEnvs(); });

const EMAIL = 'nurse@example.com', TOKEN = 'issuer|nurse';
const CARE: CustomerPermission[] = ['care', 'note', 'ids'];
const people = (client: Client) => client.query(api.visits.access.people, {});
const row = async (world: World, email = EMAIL) => (await people(world.owner)).find(person => person.email === email)!;
const access = (client: Client) => client.query(api.auth.staffAccess.myAccess, {});
const links = (world: World) => world.t.run(async ctx => (await ctx.db.query('serviceStaffIdentities').take(10)).map(({ staffId, tokenIdentifier }) => ({ staffId, tokenIdentifier })));
const history = (world: World, entityId: string, entityType = 'staffGrant') => world.t.run(async ctx => await ctx.db.query('recordChanges')
  .withIndex('by_entityType_and_entityId_and_recordedAt', q => q.eq('entityType', entityType).eq('entityId', entityId)).take(20));
const invite = (world: World, more: Partial<{ email: string; branchIds: Id<'branches'>[]; access: CustomerPermission[]; registrationPropertyIds: Id<'properties'>[]; staffId: Id<'staff'> | null }> = {}) =>
  world.owner.mutation(api.visits.access.invite, { email: EMAIL, branchIds: [world.branchId], access: CARE, registrationPropertyIds: [], staffId: null, ...more });
const nurse = (world: World) => world.t.withIdentity({ email: EMAIL, tokenIdentifier: TOKEN, emailVerified: true, name: 'Example Nurse' });
const accept = async (world: World) => { await nurse(world).mutation(api.auth.staffAccess.claimInvite, {}); return nurse(world); };
const revoke = async (world: World, email = EMAIL) => { const { grantId, revision } = await row(world, email); await world.owner.mutation(api.auth.staffAccess.setGrant, { email, role: null, branchIds: [], expectedGrant: { id: grantId, revision } }); };
const inTeam = async (world: World, role: 'manager' | 'cashier', more: { email?: string; confirmTill?: boolean; branchIds?: Id<'branches'>[] } = {}) => {
  const email = more.email ?? EMAIL, known = await row(world, email) as Awaited<ReturnType<typeof row>> | undefined;
  return world.owner.mutation(api.auth.staffAccess.setGrant, { email, role, branchIds: more.branchIds ?? [world.branchId], expectedGrant: known ? { id: known.grantId, revision: known.revision } : null, ...(more.confirmTill ? { confirmTill: true } : {}) });
};
const save = async (world: World, email: string, next: CustomerPermission[] | null, more: { confirmTill?: boolean; registrationPropertyIds?: Id<'properties'>[]; expectedRevision?: number } = {}) => {
  const { grantId, revision } = await row(world, email);
  return world.owner.mutation(api.visits.access.setPerson, { grantId, expectedRevision: revision, access: next, ...more });
};
/** Desk areas that are open to someone. */
const areas = async (client: Client) => Object.entries((await access(client)).capabilities).filter(([key, open]) => open && key !== 'customerVisit').map(([key]) => key);

describe('inviting the Visit team', () => {
  it('sets list, branches, villas and service person in one step, and never opens the till on the way', async () => {
    const world = await visitWorld(modules);
    const { grantId, revision } = await invite(world, { access: ['ids', 'note', 'care'], registrationPropertyIds: [world.propertyId], staffId: world.staffId });
    expect(await row(world)).toMatchObject({ grantId, revision, role: 'cashier', claimed: false, expired: false, access: CARE, permissions: CARE, locked: [], branchIds: [world.branchId], registrationPropertyIds: [world.propertyId], staffId: world.staffId });
    expect(await links(world)).toEqual([]);
    // Before they accept there is nothing to sign in to.
    expect((await access(nurse(world))).role).toBeNull();
    const client = await accept(world);
    expect(await access(client)).toMatchObject({ role: 'cashier', customerPages: true, customerSwitches: { visit: true } });
    // No `setup` switch, so no Customer settings link.
    expect((await access(client)).customerSetup).toBeUndefined();
    expect((await access(world.owner)).customerSetup).toBe(true);
    expect(await areas(client)).toEqual([]);
    expect(await links(world)).toEqual([{ staffId: world.staffId, tokenIdentifier: TOKEN }]);
    expect(await row(world)).toMatchObject({ claimed: true, access: CARE, staffId: world.staffId });
    expect((await history(world, grantId)).map(({ kind, actor, after }) => ({ kind, actor, after }))).toMatchObject([
      { kind: 'invited', actor: 'owner@example.com', after: { email: EMAIL, customerAccess: [...CARE, 'noTill'], staffId: world.staffId } }, { kind: 'claimed', actor: EMAIL, after: { customerAccess: [...CARE, 'noTill'], staffId: world.staffId } },
    ]);
  });

  it('opens no action either: those resolve the person outside a transaction', async () => {
    const world = await visitWorld(modules);
    await invite(world, { access: CUSTOMER_PERMISSIONS.filter(key => key !== 'money' && key !== 'refund') });
    const client = await accept(world);
    for (const on of ['true', '']) {
      vi.stubEnv('CUSTOMER_VISIT_ENABLED', on);
      for (const call of [() => client.action(api.messaging.channels.line.getPushQuota, {}), () => client.action(api.settings.emails.sendTestEmail, {}), () => client.action(api.messaging.adminReply.followUpOptions, { sessionId: '10099conversations' as Id<'conversations'> })]) {
        await expect(call()).rejects.toThrow('Not authorized');
      }
    }
  });

  it('refuses money and refund, no switch at all, a second invitation, and villas without their switch or branch', async () => {
    const world = await visitWorld(modules);
    for (const key of ['money', 'refund'] as const) await expect(invite(world, { access: ['care', key] })).rejects.toThrow('Visit team has no Checkout');
    await expect(invite(world, { access: [] })).rejects.toThrow('at least one switch');
    await expect(invite(world, { branchIds: [] })).rejects.toThrow('at least one branch');
    await expect(invite(world, { access: ['care'], registrationPropertyIds: [world.propertyId] })).rejects.toThrow('Villas need the switch');
    const other = await world.t.run(ctx => seedTestBranch(ctx, 'other'));
    await expect(invite(world, { branchIds: [other], registrationPropertyIds: [world.propertyId] })).rejects.toThrow('resort branch');
    await invite(world);
    await expect(invite(world)).rejects.toThrow('already has access or an open invitation');
    await expect(invite(world, { email: 'owner@example.com' })).rejects.toThrow('already has access');
  });

  it('refuses a service person who left, already signs in, or is in another open invitation', async () => {
    const world = await visitWorld(modules);
    await invite(world, { staffId: world.staffId });
    await expect(invite(world, { email: 'second@example.com', staffId: world.staffId })).rejects.toThrow('already has an open invitation');
    await accept(world);
    await expect(invite(world, { email: 'second@example.com', staffId: world.staffId })).rejects.toThrow('already has a sign-in');
    await world.t.run(ctx => ctx.db.patch(world.staffId, { status: 'archived' }));
    await expect(invite(world, { email: 'second@example.com', staffId: world.staffId })).rejects.toThrow('active in Therapists');
  });

  it('lets a service person go once an invitation has expired, and checks again when it is resent', async () => {
    const world = await visitWorld(modules);
    const first = await invite(world, { staffId: world.staffId });
    vi.setSystemTime(NOON + STAFF_INVITATION_TTL_MS + 1);
    const second = await invite(world, { email: 'second@example.com', staffId: world.staffId });
    const resend = async (email: string) => { const { grantId, revision } = await row(world, email); return world.owner.mutation(api.auth.staffAccess.updateInvitation, { grantId, expectedRevision: revision, action: 'resend' }); };
    // The newer one holds the service person now; its own renewal is no conflict.
    await expect(resend(EMAIL)).rejects.toThrow('already has an open invitation');
    await resend('second@example.com');
    await expect(nurse(world).mutation(api.auth.staffAccess.claimInvite, {})).rejects.toThrow('expired');
    await world.t.withIdentity({ email: 'second@example.com', tokenIdentifier: 'issuer|second', emailVerified: true }).mutation(api.auth.staffAccess.claimInvite, {});
    expect(await links(world)).toEqual([{ staffId: world.staffId, tokenIdentifier: 'issuer|second' }]);
    await expect(resend(EMAIL)).rejects.toThrow('already has a sign-in');
    // Two that are open at once, however that came: the first to accept keeps the service person.
    await world.t.run(ctx => ctx.db.patch(first.grantId, { inviteExpiresAt: Date.now() + 1000 }));
    await accept(world);
    expect(await links(world)).toEqual([{ staffId: world.staffId, tokenIdentifier: 'issuer|second' }]);
    expect((await row(world)).staffId).toBeNull();
    expect((await row(world, 'second@example.com')).grantId).toBe(second.grantId);
  });

  it('is the owner\'s alone, and refuses while the page is off', async () => {
    const world = await visitWorld(modules);
    const { grantId, revision } = await invite(world);
    const calls = (client: Client) => [
      () => client.query(api.visits.access.people, {}), () => client.query(api.visits.access.seeAs, { grantId }), () => client.mutation(api.visits.access.setPerson, { grantId, expectedRevision: revision, access: [] }),
      () => client.mutation(api.visits.access.invite, { email: 'x@example.com', branchIds: [world.branchId], access: ['care'], registrationPropertyIds: [], staffId: null }),
    ];
    for (const client of [world.t, await world.person('lead', [...CUSTOMER_PERMISSIONS], { role: 'manager' }), await world.person('till')]) for (const call of calls(client)) await expect(call()).rejects.toThrow(/Not (authorized|authenticated)/);
    vi.stubEnv('CUSTOMER_VISIT_ENABLED', '');
    for (const call of calls(world.owner)) await expect(call()).rejects.toThrow('switched off');
  });
});

describe('the link to a service person', () => {
  it('opens their own assigned work and nothing more, with the page on or off; without the link there is none', async () => {
    const world = await visitWorld(modules);
    await world.appointment({ customerId: world.customerId });
    await invite(world, { access: ['note'], staffId: world.staffId });
    const client = await accept(world), work = () => client.query(api.services.intake.listAssignedFulfillment, {});
    for (const on of ['true', '']) {
      vi.stubEnv('CUSTOMER_VISIT_ENABLED', on);
      expect(await work()).toEqual([expect.objectContaining({ guest: 'Guest', service: 'Thai Massage' })]);
      expect(await areas(client)).toEqual([]);
    }
    await world.t.run(async ctx => { for (const link of await ctx.db.query('serviceStaffIdentities').collect()) await ctx.db.delete(link._id); });
    expect(await work()).toBeNull();
  });

  it('is made only on accepting, and not when the person left or got another sign-in meanwhile', async () => {
    const world = await visitWorld(modules);
    await invite(world, { staffId: world.staffId });
    await world.t.run(ctx => ctx.db.patch(world.staffId, { status: 'archived' }));
    await accept(world);
    expect(await links(world)).toEqual([]);
    await revoke(world);
    await world.t.run(ctx => ctx.db.patch(world.staffId, { status: 'active' }));
    await invite(world, { staffId: world.staffId });
    await world.person('faster');
    await world.owner.mutation(api.services.intake.setFulfillmentAccount, { staffId: world.staffId, email: 'faster@example.com' });
    await accept(world);
    expect(await links(world)).toEqual([{ staffId: world.staffId, tokenIdentifier: 'issuer|faster' }]);
  });

  it('goes with their access, and never comes back with a new invitation', async () => {
    const world = await visitWorld(modules);
    await invite(world, { staffId: world.staffId });
    const client = await accept(world);
    await revoke(world);
    expect(await links(world)).toEqual([]);
    expect((await access(client)).role).toBeNull();
    // One left behind from an earlier time doesn't count either.
    await world.t.run(ctx => ctx.db.insert('serviceStaffIdentities', { staffId: world.staffId, tokenIdentifier: TOKEN }));
    await invite(world, { access: ['care'] });
    await accept(world);
    expect(await links(world)).toEqual([]);
    expect(await client.query(api.services.intake.listAssignedFulfillment, {})).toBeNull();
  });

  it('stays for someone with the till, as before lists: past commission is theirs by it', async () => {
    const world = await visitWorld(modules);
    await world.person('till', ['money', 'care']);
    await world.owner.mutation(api.services.intake.setFulfillmentAccount, { staffId: world.staffId, email: 'till@example.com' });
    await revoke(world, 'till@example.com');
    expect(await links(world)).toHaveLength(1);
  });
});

describe('Visit team never gets the till by accident', () => {
  const ASKS = 'Choose whether they should get Checkout';

  it('asks before the list goes, a promotion, and inviting them again in Team', async () => {
    const world = await visitWorld(modules);
    await invite(world);
    const client = await accept(world);
    await expect(save(world, EMAIL, null)).rejects.toThrow(ASKS);
    await expect(inTeam(world, 'manager')).rejects.toThrow(ASKS);
    expect(await areas(client)).toEqual([]);
    // Changing their branches in Team asks nothing and keeps the list.
    const other = await world.t.run(ctx => seedTestBranch(ctx, 'other'));
    await inTeam(world, 'cashier', { branchIds: [world.branchId, other] });
    expect(await row(world)).toMatchObject({ access: CARE, branchIds: [world.branchId, other] });
    await revoke(world);
    await expect(inTeam(world, 'cashier')).rejects.toThrow(ASKS);
    await expect(inTeam(world, 'manager')).rejects.toThrow(ASKS);
    await inTeam(world, 'cashier', { confirmTill: true });
    expect(await areas(await accept(world))).toEqual(['checkout']);
    // Chosen once: leaving and coming back asks nothing now.
    await revoke(world);
    await inTeam(world, 'cashier');
    expect((await history(world, EMAIL, 'visitTeam')).map(({ kind }) => kind)).toEqual(['left', 'till_chosen']);
  });

  it('takes the owner\'s word: confirmed, or "money" switched on in the table', async () => {
    const world = await visitWorld(modules);
    await invite(world);
    const client = await accept(world);
    await save(world, EMAIL, ['care', 'money']);
    expect(await areas(client)).toEqual(['checkout']);
    await save(world, EMAIL, ['care']);
    expect(await areas(client)).toEqual([]);
    await save(world, EMAIL, null, { confirmTill: true });
    expect(await areas(client)).toEqual(['checkout']);
    expect((await access(client)).customerPages).toBeUndefined();
  });

  it('never asks about anyone else', async () => {
    const world = await visitWorld(modules);
    await world.person('till', ['money', 'care']);
    await world.person('lead', ['care'], { role: 'manager' });
    await save(world, 'till@example.com', null);
    await save(world, 'lead@example.com', null);
    await inTeam(world, 'manager', { email: 'till@example.com' });
    await inTeam(world, 'cashier', { email: 'new@example.com' });
    await revoke(world, 'till@example.com');
    await inTeam(world, 'cashier', { email: 'till@example.com' });
  });
});

describe('changing a list', () => {
  it('works at once, writes who changed what, and refuses an older page', async () => {
    const world = await visitWorld(modules);
    await world.appointment({ customerId: world.customerId });
    const desk = await world.person('desk', ['book', 'money']), open = () => desk.query(api.pos.customers.customerMoney, { customerId: world.customerId });
    await open();
    const { grantId, revision } = await row(world, 'desk@example.com');
    expect(await save(world, 'desk@example.com', ['book'])).toEqual({ revision: revision + 1 });
    await expect(open()).rejects.toThrow('Not authorized');
    await expect(save(world, 'desk@example.com', ['book', 'money'], { expectedRevision: revision })).rejects.toThrow('Someone changed this person');
    // The same list again is no change.
    expect(await save(world, 'desk@example.com', ['book', 'book'])).toEqual({ revision: revision + 1 });
    expect(await history(world, grantId)).toMatchObject([{ kind: 'permissions', actor: 'owner@example.com', before: { email: 'desk@example.com', customerAccess: ['book', 'money'] }, after: { customerAccess: ['book'] } }]);
    await expect(world.owner.query(api.settings.recordHistory.list, { entityType: 'staffGrant', entityId: grantId, paginationOpts: { numItems: 5, cursor: null } })).resolves.toMatchObject({ page: [{ kind: 'permissions' }] });
  });

  it('never reduces an owner, and nobody changes their own', async () => {
    const world = await visitWorld(modules);
    await expect(save(world, 'owner@example.com', [])).rejects.toThrow('An owner always has every switch');
    expect(await row(world, 'owner@example.com')).toMatchObject({ access: null, permissions: [...CUSTOMER_PERMISSIONS], locked: [...CUSTOMER_PERMISSIONS] });
  });

  it('leaves a manager\'s money and refund on', async () => {
    const world = await visitWorld(modules);
    const lead = await world.person('lead', undefined, { role: 'manager' }), before = await areas(lead);
    await save(world, 'lead@example.com', []);
    expect(await row(world, 'lead@example.com')).toMatchObject({ access: [], permissions: ['money', 'refund'], locked: ['money', 'refund'] });
    // Chats, leads and text messages are about anybody, whoever visits today, so they go with "open any customer".
    expect(await areas(lead)).toEqual(before.filter(area => area !== 'chats'));
    await save(world, 'lead@example.com', ['openAll']);
    expect(await areas(lead)).toEqual(before);
  });

  it('never keeps refunding without seeing money, however the list is saved', async () => {
    const world = await visitWorld(modules);
    await world.person('desk', ['book', 'money', 'refund']);
    await world.person('lead', ['care'], { role: 'manager' });
    for (const next of [['refund'], ['care', 'refund', 'openAll']] as CustomerPermission[][]) {
      for (const email of ['desk@example.com', 'lead@example.com']) await expect(save(world, email, next)).rejects.toThrow('needs “See money');
    }
    expect(await row(world, 'desk@example.com')).toMatchObject({ access: ['book', 'money', 'refund'] });
    // One stored some other way opens no refund, and a role change doesn't carry it to a cashier.
    const old = await world.person('old', ['refund', 'note']);
    expect((await old.query(api.visits.access.mine, {})).permissions).toEqual(['note']);
    await world.person('chief', ['refund', 'note'], { role: 'manager' });
    await expect(inTeam(world, 'cashier', { email: 'chief@example.com' })).rejects.toThrow('needs “See money');
    expect((await row(world, 'chief@example.com')).role).toBe('manager');
    // Every way to save goes through the same rule: a list with both is fine, also after a demotion.
    await save(world, 'chief@example.com', ['money', 'refund']);
    await inTeam(world, 'cashier', { email: 'chief@example.com' });
    expect(await row(world, 'chief@example.com')).toMatchObject({ role: 'cashier', permissions: ['money', 'refund'] });
  });

  it('shows which Marketing and Stock access someone still has beside their list', async () => {
    const world = await visitWorld(modules), DAY = 86_400_000;
    const names = ['nurse', 'till', 'plain', 'late', 'soon', 'other'] as const;
    const lists = { nurse: ['care'], till: ['money'], plain: undefined, late: ['money'], soon: ['care'], other: ['money'] } as const;
    for (const name of names) await world.person(name, lists[name] && [...lists[name]]);
    await world.t.run(async ctx => {
      const grants = new Map((await ctx.db.query('staffGrants').take(20)).map(grant => [grant.email, grant._id]));
      const marketing = (email: string, more: { tokenIdentifier?: string; inviteExpiresAt?: number }) => ctx.db.insert('marketingGrants', { email, role: 'viewer', createdAt: NOON, updatedAt: NOON, updatedByEmail: 'owner@example.com', ...more });
      for (const name of ['nurse', 'till', 'plain']) {
        await marketing(`${name}@example.com`, { tokenIdentifier: `issuer|${name}` });
        await ctx.db.insert('stockGrants', { branchId: world.branchId, staffGrantId: grants.get(`${name}@example.com`)!, roles: { lead: true, approver: false, buyer: false, receiver: false, requester: false }, revision: 1, changedBy: 'owner@example.com', changedAt: 1 });
      }
      await marketing('late@example.com', { inviteExpiresAt: NOON - DAY });
      await marketing('soon@example.com', { inviteExpiresAt: NOON + DAY });
      // The same address, used by another account.
      await marketing('other@example.com', { tokenIdentifier: 'issuer|someone' });
    });
    const other = Object.fromEntries((await people(world.owner)).map(person => [person.email.split('@')[0], person.other]));
    expect(other).toEqual({
      owner: { marketing: null, stock: false },
      // Stock needs Checkout, so it doesn't count without it.
      nurse: { marketing: 'viewer', stock: false }, till: { marketing: 'viewer', stock: true }, plain: { marketing: 'viewer', stock: true },
      late: { marketing: null, stock: false }, soon: { marketing: 'viewer', stock: false }, other: { marketing: null, stock: false },
    });
  });

  it('says before the first list is saved what it gives and takes', async () => {
    const today = { registersGuests: false }, rules = DEFAULT_CASHIER_RULES;
    const first = (role: 'manager' | 'cashier', shop: typeof rules) => accessChanges(role, shop, undefined, startingAccess(role, { registersGuests: false, refunds: REFUND_RULES.every(rule => shop[rule] === 'cashier') }), today);
    expect(first('cashier', rules)).toEqual({ gains: ['The page of any customer', 'The page of customers with a visit today', 'Phone and email of the customers they open'], loses: [] });
    expect(first('cashier', { ...rules, refund: 'cashier' }).loses).toEqual(['Refunds without asking a manager']);
    expect(first('cashier', { ...rules, refund: 'cashier', voidPaidSale: 'cashier', paymentFix: 'cashier' }).loses).toEqual([]);
    expect(first('manager', rules)).toEqual({ gains: ['The page of any customer', 'The page of customers with a visit today'], loses: [] });
    // Copied from someone in the Visit team.
    expect(accessChanges('cashier', rules, undefined, ['care', 'healthSee'], today)).toEqual({
      gains: ['The page of customers with a visit today', 'Care notes and treatments', 'Health results and photos'],
      loses: ['Checkout, orders and receipts', 'Bills for any customer, also without a visit today'],
    });
    expect(accessChanges('manager', rules, undefined, [], { registersGuests: true }).loses).toEqual([
      'Bills for any customer, also without a visit today', 'Phone and email of the customers they open', 'Adding bookings and checking guests in', 'Chats, leads and text messages', 'Guest registration for their villas',
    ]);
  });

  it('keeps the villas someone with "ids" was given, whatever Team saves, and opens no other villa', async () => {
    const world = await visitWorld(modules);
    const second = await world.t.run(async ctx => { const { _id, _creationTime, ...villa } = (await ctx.db.get(world.propertyId))!; void _id; void _creationTime; return ctx.db.insert('properties', { ...villa, slug: 'second' }); });
    const client = await world.person('desk', ['book']);
    await save(world, 'desk@example.com', ['book', 'ids'], { registrationPropertyIds: [world.propertyId] });
    await inTeam(world, 'cashier', { email: 'desk@example.com' });
    expect((await row(world, 'desk@example.com')).registrationPropertyIds).toEqual([world.propertyId]);
    const [mine, other] = await world.t.run(async ctx => await Promise.all([world.propertyId, second].map(propertyId => insertFixture(ctx, 'bookings', {
      propertyId, guestName: 'Guest', guestPhone: '0800000000', checkIn: TODAY, checkOut: '2026-11-12', guests: 1, nights: 2, subtotal: 1, discountAmount: 0, total: 1, currency: 'THB', paymentStatus: 'pending', status: 'confirmed', confirmationCode: propertyId, createdAt: 1,
    }))));
    const add = (bookingId: Id<'bookings'>, propertyId: Id<'properties'>) => client.mutation(api.bookings.occupantRegistration.addGuest, { bookingId, propertyId, requestId: '00000000-0000-4000-8000-000000000001' });
    for (const [bookingId, propertyId] of [[mine, second], [other, second]] as const) await expect(add(bookingId, propertyId)).rejects.toThrow('unavailable');
    await expect(save(world, 'desk@example.com', ['book', 'ids'], { registrationPropertyIds: [world.propertyId, world.propertyId] })).rejects.toThrow('distinct villas');
    // Without the switch the villa is closed; the choice waits for the day it is on again.
    await save(world, 'desk@example.com', ['book']);
    await expect(add(mine, world.propertyId)).rejects.toThrow('Not authorized');
    expect((await row(world, 'desk@example.com')).registrationPropertyIds).toEqual([world.propertyId]);
  });
});

describe('a first list', () => {
  it.each([['cashier', 'manager'], ['cashier', 'cashier'], ['manager', 'manager'], ['manager', 'cashier']] as const)('keeps what a %s does today when refunds are the %s\'s', (role, refunds) => {
    const rules = { ...DEFAULT_CASHIER_RULES, ...Object.fromEntries(REFUND_RULES.map(rule => [rule, refunds])) } as typeof DEFAULT_CASHIER_RULES;
    const list = startingAccess(role, { registersGuests: false, refunds: refunds === 'cashier' });
    expect(staffCapabilities(role, list)).toEqual(staffCapabilities(role));
    for (const visitOn of [true, false]) expect(cashierRulesFor(rules, role, list, visitOn)).toEqual(rules);
    const viewer = { role, companyScope: false, capabilities: staffCapabilities(role), finance: false };
    const before = customerLens(viewer), after = customerLens({ ...viewer, own: { permissions: customerPermissionsFor(role, list), visitOn: true } });
    expect(Object.entries(before).filter(([section, open]) => open && !after[section as keyof typeof after])).toEqual([]);
  });
});

describe('refund', () => {
  it('decides refunding, fixing a payment and voiding a paid sale, and no other rule', async () => {
    const world = await visitWorld(modules);
    const rules = async (client: Client) => (await access(client)).cashierRules;
    const shop = await rules(await world.person('till'));
    const changed = async (client: Client) => { const own = await rules(client); return Object.fromEntries(Object.entries(own).filter(([key, value]) => JSON.stringify(value) !== JSON.stringify(shop[key as keyof typeof shop]))); };
    const [may, mayNot] = [await world.person('may', ['money', 'refund']), await world.person('may-not', ['money'])];
    expect(await changed(may)).toEqual({ refund: 'cashier', paymentFix: 'cashier', voidPaidSale: 'cashier' });
    expect(await changed(mayNot)).toEqual({});
    vi.stubEnv('CUSTOMER_VISIT_ENABLED', '');
    expect(await changed(may)).toEqual({});
    vi.stubEnv('CUSTOMER_VISIT_ENABLED', 'true');
    // The shop lets every cashier refund: the list still holds this one back, also with the page off.
    const open = { ...DEFAULT_CASHIER_RULES, refund: 'cashier', paymentFix: 'cashier', voidPaidSale: 'cashier' } as const;
    for (const visitOn of [true, false]) {
      expect(cashierRulesFor(open, 'cashier', ['money'], visitOn)).toMatchObject({ refund: 'manager', paymentFix: 'manager', voidPaidSale: 'manager' });
      expect(cashierRulesFor(open, 'cashier', ['money', 'refund'], visitOn)).toEqual(open);
      expect(cashierRulesFor(open, 'cashier', undefined, visitOn)).toBe(open);
    }
  });
});

describe('people and "see the page as"', () => {
  it('shows an invitation nobody accepted in time', async () => {
    const world = await visitWorld(modules);
    await invite(world);
    vi.setSystemTime(NOON + STAFF_INVITATION_TTL_MS + 1);
    expect(await row(world)).toMatchObject({ claimed: false, expired: true });
    await expect(accept(world)).rejects.toThrow('expired');
  });

  it('answers what the person\'s own calls answer, and nothing once their access is gone', async () => {
    const world = await visitWorld(modules);
    await world.appointment({ customerId: world.customerId });
    await world.t.run(ctx => ctx.db.insert('customers', { name: 'Away Example', createdBy: 'test', createdAt: 1, updatedAt: 1 }));
    for (const [name, list, reach] of [['care', ['care'], 'today'], ['all', ['care', 'money', 'openAll'], 'everyone'], ['nothing', [], 'none'], ['no-list', undefined, 'none']] as const) {
      const client = await world.person(name, list ? [...list] : undefined), { grantId } = await row(world, `${name}@example.com`);
      const seen = (await world.owner.query(api.visits.access.seeAs, { grantId }))!;
      expect(seen).toMatchObject({ email: `${name}@example.com`, reach, permissions: (await client.query(api.visits.access.mine, {})).permissions, checkout: (await access(client)).capabilities.checkout });
      if (reach === 'none') { expect(seen.customers).toEqual([]); continue; }
      const own = await client.query(api.pos.customers.listCustomers, { query: '', archived: false, today: TODAY, paginationOpts: { numItems: 20, cursor: null } });
      if (reach === 'today') expect(seen.customers).toEqual(own.page.map(customer => ({ id: customer._id, name: customer.name, contact: customer.contact })));
      expect(JSON.stringify(seen)).not.toMatch(/0810000001|081 000|customer@example/);
    }
    await invite(world);
    const { grantId } = await row(world);
    await revoke(world);
    expect(await world.owner.query(api.visits.access.seeAs, { grantId })).toBeNull();
  });

  it('shows the first 20 of a busy day, from the first 500 appointments of it', async () => {
    const world = await visitWorld(modules);
    await world.t.run(async ctx => {
      for (let i = 0; i < 520; i++) {
        const attendeeId = i < 30 || i === 510 ? await ctx.db.insert('customers', { name: `Guest ${String(i).padStart(2, '0')}`, createdBy: 'test', createdAt: 1, updatedAt: 1 }) : undefined;
        await insertFixture(ctx, 'appointments', { ...(attendeeId ? { attendeeId } : {}), serviceId: world.massage, staffId: world.staffId, start: NOON + i, end: NOON + i + 1, blockedUntil: NOON + i + 1, guestName: 'Guest', guestPhone: '', price: 1, currency: 'THB', status: 'booked', paymentStatus: 'unpaid', source: 'admin', confirmationCode: 'V', accessToken: 'v', createdAt: 1 });
      }
    });
    const care = await world.person('care', ['care']);
    const seen = await world.owner.query(api.visits.access.seeAs, { grantId: (await row(world, 'care@example.com')).grantId });
    expect(seen).toMatchObject({ more: true, customers: { length: 20 } });
    const list = await care.query(api.pos.customers.listCustomers, { query: '', archived: false, today: TODAY, paginationOpts: { numItems: 50, cursor: null } });
    expect(list).toMatchObject({ isDone: true, page: { length: 30 } });
  });

  it('says so instead of showing half a team', async () => {
    const world = await visitWorld(modules);
    await world.t.run(async ctx => { for (let i = 0; i < 501; i++) await ctx.db.insert('staffGrants', { email: `p${i}@example.com`, role: 'cashier', branchIds: [world.branchId], createdAt: 1, updatedAt: 1, updatedByEmail: 'x' }); });
    await expect(people(world.owner)).rejects.toThrow('too large');
  });
});

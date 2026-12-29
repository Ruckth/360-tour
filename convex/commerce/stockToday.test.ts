// @vitest-environment edge-runtime
import { describe, expect, it } from 'vitest';
import { api } from '../_generated/api';
import type { Id } from '../_generated/dataModel';
import type { MutationCtx } from '../_generated/server';
import { requireStaff } from '../auth/model';
import { addDaysIso } from '../shared/dates';
import { resortTodayIso } from '../shared/time';
import { addCountStaff, allPages, countBase, fakeCountTimers, refusal, seedCountItem } from '../testing/stockCount.test-support';
import { emptyStockRoles, type StockRoles } from './private/stockAccess';
import { readCountAccess } from './private/stockCount';
import { approvalFor } from './private/stockCountReview';
import { mayApproveForToday } from './private/stockToday';

/** Every count is checked against the list its link opens, on rows beside others the list leaves out. */

const summary = api.commerce.stockToday.summary;
const stock = api.commerce.stock;
const purchasing = api.commerce.purchasing;
const DAY = 86_400_000;
const today = resortTodayIso();
const EVERY: StockRoles = { requester: true, approver: true, buyer: true, receiver: true, lead: true };
const shown = (count: number) => (count === 0 ? undefined : { count: Math.min(count, 9), more: count > 9 });

fakeCountTimers();

async function fixture() {
  const base = await countBase();
  const { t, branchId, otherBranchId } = base;
  const person = async (name: string, roles: Partial<StockRoles>, role: 'manager' | 'cashier' = 'cashier') => {
    await t.run(ctx => addCountStaff(ctx, { email: `${name}@example.com`, tokenIdentifier: name, role, branchIds: [branchId], roles }));
    return base.as(`${name}@example.com`, name);
  };
  const boss = await person('boss', EVERY, 'manager');
  const seed = await t.run(async ctx => {
    const categoryId = await ctx.db.insert('productCategories', { name: 'Shop', sort: 0 });
    const supplierId = await ctx.db.insert('suppliers', { name: 'Coastal Supply', nameKey: 'coastal supply', status: 'active', revision: 1, createdAt: 1, updatedAt: 1 });
    return { categoryId, supplierId, robe: await seedCountItem(ctx, branchId, categoryId, { name: 'Robe' }) };
  });
  let seq = 0;
  const next = () => String(++seq).padStart(5, '0');
  /** Writes `count` rows with `write`, in one go. */
  const times = (count: number, write: (ctx: MutationCtx, index: number) => Promise<unknown>) =>
    t.run(async ctx => { for (let index = 0; index < count; index++) await write(ctx, index); });
  const item = (extra: Partial<Parameters<typeof seedCountItem>[3]> = {}, at = branchId) => (ctx: MutationCtx) => seedCountItem(ctx, at, seed.categoryId, { name: `Item ${next()}`, ...extra });
  const order = (expectedDate: string | undefined, phase: 'open' | 'closed' | 'draft' = 'open', at = branchId) => (ctx: MutationCtx) => ctx.db.insert('purchaseOrders', {
    branchId: at, reference: `PO-${next()}`, referenceCode: next(), status: phase === 'open' ? 'ordered' : phase === 'closed' ? 'received' : 'draft', phase,
    supplierId: seed.supplierId, supplier: { name: 'Coastal Supply' }, expectedDate, issuedRevision: 1, revision: 1, lineCount: 1,
    openLineCount: phase === 'open' ? 1 : 0, orderedUnits: 1, acceptedUnits: 0, dueUnits: phase === 'open' ? 1 : 0, totalCost: 0,
    createdByKey: 'boss', createdByLabel: 'Boss', createdAt: seq, updatedAt: seq,
  });
  const request = (requesterKey: string, status: 'awaiting_approval' | 'approved' | 'draft', fullyOrdered?: boolean, needBySort = '9999-12-31') => (ctx: MutationCtx) => ctx.db.insert('purchaseRequests', {
    branchId, reference: `PR-${next()}`, referenceCode: next(), status, requesterKey, requesterLabel: requesterKey, lineCount: 1, revision: 1, needBySort, fullyOrdered,
    submittedAt: seq, createdAt: seq, updatedAt: seq,
  });
  const transfer = (state: 'draft' | 'inTransit' | 'received', to = branchId) => (ctx: MutationCtx) => ctx.db.insert('stockTransfers', {
    originId: to === branchId ? otherBranchId : branchId, destinationId: to, sourceKey: next(), state, createdBy: 'boss', createdAt: seq,
  });
  const hold = (status: 'open' | 'declined') => async (ctx: MutationCtx) => ctx.db.insert('purchaseHolds', {
    branchId, status, receiptReference: 'GR-1', variantId: seed.robe, item: { productName: 'Robe', variantLabel: 'Standard' },
    receiptId: await ctx.db.insert('supplierReceipts', {
      branchId, reference: `GR-${next()}`, kind: 'direct', lineCount: 1, acceptedUnits: 0, rejectedUnits: 0, heldUnits: 2, hasExceptions: true,
      actorKey: 'boss', actorLabel: 'Boss', createdAt: 1, revision: 1,
    }),
    quantity: 2, acceptedQuantity: 0, reason: 'Not ordered', supplierName: 'Coastal Supply', createdAt: 1, revision: 1,
  });
  const see = (who = boss, at = branchId, on = today) => who.query(summary, { branchId: at, today: on });
  return { ...base, ...seed, boss, person, times, item, order, request, transfer, hold, see };
}
type Fixture = Awaited<ReturnType<typeof fixture>>;

const balances = (f: Fixture, filter: { recountOnly?: boolean; lowOnly?: boolean }) =>
  allPages(paginationOpts => f.boss.query(stock.listBalances, { branchId: f.branchId, ...filter, paginationOpts }));
const requests = (f: Fixture, view: { kind: 'approvalQueue' } | { kind: 'approved'; fullyOrdered: boolean }) =>
  allPages(paginationOpts => f.boss.query(purchasing.requests, { branchId: f.branchId, view, paginationOpts }));

it.each([0, 1, 9, 10, 14])('counts %i items to recount as the Needs recount list does, archived ones included', async count => {
  const f = await fixture();
  await f.times(count, (ctx, index) => f.item({ onHand: 3, needsRecount: true, status: index === 0 ? 'archived' : 'active' })(ctx));
  await f.times(2, f.item({ onHand: 3 }));
  await f.times(2, f.item({ onHand: 3, needsRecount: true }, f.otherBranchId));
  expect(await balances(f, { recountOnly: true })).toHaveLength(count);
  expect((await f.see()).recount).toEqual(shown(count));
});

it.each([0, 1, 9, 12])('counts %i expired lots as the review does', async count => {
  const f = await fixture();
  const lot = (expiresAt: number, inStock = true) => async (ctx: MutationCtx, index: number) => {
    const lotId = await ctx.db.insert('stockLots', { variantId: f.robe, code: `L-${expiresAt}-${index}`, expiresAt, receivedAt: 1 });
    await ctx.db.insert('stockLotBalances', { branchId: f.branchId, variantId: f.robe, lotId, expiresAt, onHand: inStock ? 1 : 0, inStock, revision: 1 });
  };
  await f.times(count, lot(Date.now() - DAY));
  await f.times(2, lot(Date.now() + DAY));
  await f.times(2, lot(Date.now() - DAY - 1000, false));
  expect((await f.boss.query(api.commerce.stockLots.expiredLotsReview, { branchId: f.branchId })).lots).toHaveLength(count);
  expect((await f.see()).expiredLots).toEqual(shown(count));
});

describe('low on stock', () => {
  const point = (f: Fixture, onHand: number | undefined, quantity: number | undefined, status: 'active' | 'archived' = 'active') => async (ctx: MutationCtx) => {
    const variantId = await f.item({ onHand, status })(ctx);
    await ctx.db.insert('stockReorderPoints', { branchId: f.branchId, variantId, quantity, revision: 1, changedBy: 'boss', changedAt: 1 });
  };
  const low = (f: Fixture, who = f.boss) => who.query(api.commerce.stockToday.lowStock, { branchId: f.branchId });

  it('counts what the Low stock list shows', async () => {
    const f = await fixture();
    await f.times(1, point(f, 2, 5));
    await f.times(1, point(f, 5, 5));
    await f.times(1, point(f, 0, 5));
    await f.times(1, point(f, -1, 0));
    expect(await balances(f, { lowOnly: true })).toHaveLength(4);
    // Above its point, cleared, never stocked and archived: none is low.
    await f.times(1, point(f, 6, 5));
    await f.times(1, point(f, 1, undefined));
    await f.times(1, point(f, undefined, 5));
    await f.times(1, point(f, 1, 5, 'archived'));
    expect(await balances(f, { lowOnly: true })).toHaveLength(4);
    expect(await low(f)).toEqual({ count: 4, more: false });
    await f.times(1, point(f, 1, 5));
    expect(await low(f)).toEqual({ count: 5, more: false });
  });

  it('counts up to 100 set points, cleared ones aside, and says nothing when none is low', async () => {
    const f = await fixture();
    await f.times(30, point(f, 1, undefined));
    await f.times(97, point(f, 9, 5));
    expect(await low(f)).toBeNull();
    await f.times(3, point(f, 1, 5));
    expect(await low(f)).toEqual({ count: 3, more: false });
  });

  it('stops at 10 low items: 9+, however many points the branch has', async () => {
    const f = await fixture();
    await f.times(120, point(f, 1, 5));
    expect(await low(f)).toEqual({ count: 9, more: true });
  });

  it('gives no number past 100 set points or 200 rows, unless 10 low ones turned up first', async () => {
    const f = await fixture();
    await f.times(101, point(f, 9, 5));
    expect(await low(f)).toEqual({ unknown: true });
    const cleared = await fixture();
    await cleared.times(200, point(cleared, 1, undefined));
    await cleared.times(1, point(cleared, 1, 5));
    expect(await low(cleared)).toEqual({ unknown: true });
  });

  it('is for requesters: nothing for anyone else', async () => {
    const f = await fixture();
    await f.times(1, point(f, 1, 5));
    expect(await low(f, await f.person('nok', { receiver: true, lead: true }))).toBeNull();
    expect(await low(f, f.owner)).toBeNull();
    expect(await low(f, await f.person('fern', { requester: true }))).toEqual({ count: 1, more: false });
    // Today's other jobs are read on their own, so a sale doesn't rerun them for this count.
    expect(await f.see()).not.toHaveProperty('lowStock');
  });
});

it.each([0, 1, 9, 11])('counts %i deliveries due today or earlier as the order lists do', async count => {
  const f = await fixture();
  await f.times(count, (ctx, index) => f.order(addDaysIso(today, -(index % 3)))(ctx));
  for (const other of [f.order(addDaysIso(today, 1)), f.order(undefined), f.order(today, 'closed'), f.order(today, 'draft'), f.order(today, 'open', f.otherBranchId)]) await f.times(1, other);
  const list = async (kind: 'overdue' | 'dueSoon') => allPages(async paginationOpts => {
    const result = await f.boss.query(purchasing.orders, { branchId: f.branchId, view: { kind }, paginationOpts });
    return { ...result, page: result.page.map(({ _id, expectedDate, dueUnits }) => ({ _id, expectedDate, dueUnits })) };
  });
  const due = [...await list('overdue'), ...await list('dueSoon')].filter(order => order.expectedDate! <= today);
  expect(due).toHaveLength(count);
  expect(due.every(order => order.dueUnits > 0)).toBe(true);
  const waiting = shown(count);
  expect((await f.see()).deliveriesDue).toEqual(waiting && { ...waiting, ...(count === 1 ? { orderId: due[0]._id } : {}) });
});

describe('deliveries this person may not receive', () => {
  const separate = (f: Fixture) => f.t.run(ctx => ctx.db.insert('stockBranchPolicies', { branchId: f.branchId, directOrder: false, directReceipt: false, separateReceiving: true, revision: 1, changedBy: 'owner', changedAt: 1 }));

  it('says so only where the branch separates receiving and they issued every one', async () => {
    const f = await fixture();
    await f.times(2, f.order(today));
    expect((await f.see()).deliveriesDue).toEqual({ count: 2, more: false });
    await separate(f);
    expect((await f.see()).deliveriesDue).toEqual({ count: 2, more: false, theirs: true });
    // Someone else at the branch may receive them.
    expect((await f.see(await f.person('nok', { receiver: true }))).deliveriesDue).toEqual({ count: 2, more: false });
    // One issued by another person: there is a delivery this viewer can receive.
    await f.t.run(async ctx => {
      const first = (await ctx.db.query('purchaseOrders').first())!;
      await ctx.db.patch(first._id, { createdByKey: 'nok' });
    });
    expect((await f.see()).deliveriesDue).toEqual({ count: 2, more: false });
  });

  it('names no order to open for the only delivery when it is their own', async () => {
    const f = await fixture();
    await separate(f);
    await f.times(1, f.order(today));
    expect((await f.see()).deliveriesDue).toEqual({ count: 1, more: false, theirs: true });
  });

  it('makes no claim past what it read', async () => {
    const f = await fixture();
    await separate(f);
    await f.times(10, f.order(today));
    expect((await f.see()).deliveriesDue).toEqual({ count: 9, more: true });
  });
});

it('follows the day the page sends', async () => {
  const f = await fixture();
  await f.times(1, f.order(addDaysIso(today, 1)));
  expect(await f.see()).toEqual({});
  expect(await f.see(f.boss, f.branchId, addDaysIso(today, 1))).toEqual({ deliveriesDue: { count: 1, more: false, orderId: expect.any(String) } });
  for (const bad of ['', '2026-02-30', 'today']) await expect(f.see(f.boss, f.branchId, bad)).rejects.toMatchObject(refusal('INVALID_DATE'));
});

it.each([0, 1, 2, 9, 10])('counts %i transfers arriving, with the id of the only one', async count => {
  const f = await fixture();
  await f.times(count, f.transfer('inTransit'));
  for (const other of [f.transfer('draft'), f.transfer('received'), f.transfer('inTransit', f.otherBranchId)]) await f.times(1, other);
  const list = await allPages(paginationOpts => f.boss.query(api.commerce.stockExpansion.listTransfers, { branchId: f.branchId, direction: 'destination', state: 'inTransit', paginationOpts }));
  expect(list).toHaveLength(count);
  const waiting = shown(count);
  expect((await f.see()).transfersArriving).toEqual(waiting && { ...waiting, ...(count === 1 ? { transferId: list[0]._id } : {}) });
});

describe('requests', () => {
  it.each([[0, 0], [0, 3], [1, 0], [2, 9], [9, 4], [10, 9], [3, 10], [12, 12]])('counts %i to approve beside %i of the approver’s own', async (others, own) => {
    const f = await fixture();
    // The person's own come first in the queue, where they would hide the others.
    await f.times(own, f.request('boss', 'awaiting_approval', undefined, '2026-01-01'));
    await f.times(others, f.request('nok', 'awaiting_approval'));
    await f.times(2, f.request('nok', 'draft'));
    const list = await requests(f, { kind: 'approvalQueue' });
    expect(list.filter(request => !request.mine)).toHaveLength(others);
    expect((await f.see()).requestsToApprove).toEqual(shown(others));
  });

  it('stays exact past many own requests, and gives no number once they could hide someone else’s', async () => {
    const f = await fixture();
    await f.times(3, f.request('nok', 'awaiting_approval', undefined, '2026-01-01'));
    await f.times(39, f.request('boss', 'awaiting_approval', undefined, '2026-01-02'));
    await f.times(1, f.request('nok', 'awaiting_approval'));
    expect((await f.see()).requestsToApprove).toEqual({ count: 4, more: false });
    await f.times(20, f.request('boss', 'awaiting_approval', undefined, '2026-01-02'));
    expect(await f.see()).not.toHaveProperty('requestsToApprove');
  });

  it.each([0, 1, 9, 13])('counts %i approved to order as the Approved list does', async count => {
    const f = await fixture();
    await f.times(count, (ctx, index) => f.request('nok', 'approved', index % 2 ? false : undefined)(ctx));
    await f.times(2, f.request('nok', 'approved', true));
    expect(await requests(f, { kind: 'approved', fullyOrdered: false })).toHaveLength(count);
    expect((await f.see()).requestsToOrder).toEqual(shown(count));
  });
});

it.each([0, 1, 9, 10])('counts %i open held deliveries as the held goods queue does', async count => {
  const f = await fixture();
  await f.times(count, f.hold('open'));
  await f.times(2, f.hold('declined'));
  expect(await allPages(paginationOpts => f.boss.query(purchasing.holds, { branchId: f.branchId, status: 'open', paginationOpts }))).toHaveLength(count);
  expect((await f.see()).heldDeliveries).toEqual(shown(count));
});

describe('counts to review', () => {
  const count = api.commerce.stockCount;

  type Who = 'me' | 'other' | 'third';
  /** A count in review at a branch with these leads, where these people saved a count. `invited`: lead grants nobody signed in to. */
  async function inReview({ leads, counted, invited = 0 }: { leads: Who[]; counted: (Who | 'owner')[]; invited?: number }) {
    const f = await countBase();
    const robe = await f.t.run(async ctx => {
      const categoryId = await ctx.db.insert('productCategories', { name: 'Shop', sort: 0 });
      for (let index = 0; index < invited; index++) {
        await addCountStaff(ctx, { email: `invited${index}@example.com`, role: 'cashier', branchIds: [f.branchId], roles: { lead: true } });
      }
      for (const who of ['me', 'other', 'third'] as const) {
        const roles = leads.includes(who) ? { lead: true } : { receiver: true };
        await addCountStaff(ctx, { email: `${who}@example.com`, tokenIdentifier: who, role: 'cashier', branchIds: [f.branchId], roles });
      }
      await addCountStaff(ctx, { email: 'nok@example.com', tokenIdentifier: 'receiver', role: 'cashier', branchIds: [f.branchId], roles: { receiver: true } });
      return seedCountItem(ctx, f.branchId, categoryId, { name: 'Robe' });
    });
    const sessionId = await f.start({ scope: { kind: 'items', variantIds: [robe] } }, f.owner);
    const [line] = await f.lines(sessionId, f.owner);
    await f.receiver.mutation(count.saveCounts, { branchId: f.branchId, sessionId, entries: [{ lineId: line._id, quantity: 0, mode: 'replace', clientKey: 'k1', expectedRevision: line.revision }] });
    await f.receiver.mutation(count.sendCountForReview, { branchId: f.branchId, sessionId });
    await f.t.run(async ctx => {
      for (const actor of counted) {
        await ctx.db.insert('stockCountEntries', {
          sessionId, lineId: line._id, variantId: robe, actor, actorLabel: actor, quantity: 0, mode: 'replace',
          clientKey: 'x', fingerprint: 'x', countedQty: 0, lineRevision: 2, recountRound: 0, at: 1,
        });
      }
    });
    /** Both answers for one person: the review's approver rule and Today's lighter one. */
    const answers = (who: Who | 'owner') => f.as(`${who}@example.com`, who).run(async ctx => {
      const staff = await requireStaff(ctx, 'checkout');
      const access = await readCountAccess(ctx, staff, f.branchId);
      const session = (await ctx.db.get(sessionId))!;
      const { status } = await approvalFor(ctx, session, staff, access);
      return { status, today: await mayApproveForToday(ctx, session, staff, access.owner) };
    });
    return { answers };
  }

  it.each<[string, Who | 'owner', Parameters<typeof inReview>[0], string]>([
    ['the owner who counted', 'owner', { leads: ['me', 'other'], counted: ['owner', 'me', 'other'] }, 'ready'],
    ['the only lead, who did not count', 'me', { leads: ['me'], counted: [] }, 'ready'],
    ['the only lead, who counted', 'me', { leads: ['me'], counted: ['me'] }, 'confirmSelfApproval'],
    ['one of two leads, neither counted', 'me', { leads: ['me', 'other'], counted: [] }, 'ready'],
    ['the lead who did not count', 'me', { leads: ['me', 'other'], counted: ['other'] }, 'ready'],
    ['the lead who counted, the other did not', 'me', { leads: ['me', 'other'], counted: ['me'] }, 'anotherLead'],
    ['two leads who both counted', 'me', { leads: ['me', 'other'], counted: ['me', 'other'] }, 'ownerOnly'],
    ['every lead counted', 'me', { leads: ['me', 'other', 'third'], counted: ['me', 'other', 'third'] }, 'ownerOnly'],
    ['one active lead beside invitations', 'me', { leads: ['me'], counted: ['me'], invited: 3 }, 'confirmSelfApproval'],
    ['two active leads among many invitations', 'me', { leads: ['me', 'other'], counted: ['me'], invited: 3 }, 'anotherLead'],
  ])('answers as the approver rule does for %s', async (_, who, setup, status) => {
    const { answers } = await inReview(setup);
    expect(await answers(who)).toEqual({ status, today: status === 'ready' || status === 'confirmSelfApproval' });
  });

  it('leaves the job out where so many lead grants are inactive that a short read can’t tell', async () => {
    const { answers } = await inReview({ leads: ['me'], counted: ['me'], invited: 12 });
    expect(await answers('me')).toEqual({ status: 'confirmSelfApproval', today: false });
  });

  /** Counts the robe as `by` and sends it. */
  async function sent(f: Fixture, by: Fixture['boss']) {
    const sessionId = await f.start({ scope: { kind: 'items', variantIds: [f.robe] } }, f.boss);
    const [line] = await f.lines(sessionId, f.boss);
    await by.mutation(count.saveCounts, { branchId: f.branchId, sessionId, entries: [{ lineId: line._id, quantity: 0, mode: 'replace', clientKey: 'k1', expectedRevision: line.revision }] });
    expect(await f.see()).not.toHaveProperty('countsToReview');
    await by.mutation(count.sendCountForReview, { branchId: f.branchId, sessionId });
    return sessionId;
  }
  /** The review page's own answer for the same person. */
  const mayApprove = async (f: Fixture, sessionId: Id<'stockCountSessions'>, who: Fixture['boss']) =>
    (await who.query(count.countReview, { branchId: f.branchId, sessionId })).permissions.canApprove;

  it('shows the count, by id, to whoever may approve it', async () => {
    const f = await fixture();
    const nok = await f.person('nok', { receiver: true });
    const lead = await f.person('kai', { lead: true, receiver: true });
    const sessionId = await sent(f, lead);
    const waiting = { countsToReview: { count: 1, more: false, sessionId } };
    expect(await mayApprove(f, sessionId, f.boss)).toBe(true);
    expect(await f.see()).toMatchObject(waiting);
    // The lead who counted it can't while another lead didn't; the owner always may, with no stock role here.
    expect(await mayApprove(f, sessionId, lead)).toBe(false);
    expect(await f.see(lead)).toEqual({});
    expect(await mayApprove(f, sessionId, f.owner)).toBe(true);
    expect(await f.see(f.owner)).toEqual(waiting);
    expect(await f.see(nok)).toEqual({});
  });

  it('shows it to the only lead who counted it, who confirms as they approve', async () => {
    const f = await fixture();
    const sessionId = await sent(f, f.boss);
    expect(await mayApprove(f, sessionId, f.boss)).toBe(true);
    expect((await f.see()).countsToReview).toEqual({ count: 1, more: false, sessionId });
  });
});

it('gives each role only its own jobs, and nothing without one', async () => {
  const f = await fixture();
  await f.times(1, f.item({ onHand: 1, needsRecount: true }));
  await f.times(1, async ctx => {
    const lotId = await ctx.db.insert('stockLots', { variantId: f.robe, code: 'L-1', expiresAt: 1000 });
    await ctx.db.insert('stockLotBalances', { branchId: f.branchId, variantId: f.robe, lotId, expiresAt: 1000, onHand: 1, inStock: true, revision: 1 });
    const variantId = await f.item({ onHand: 1 })(ctx);
    await ctx.db.insert('stockReorderPoints', { branchId: f.branchId, variantId, quantity: 5, revision: 1, changedBy: 'boss', changedAt: 1 });
  });
  await f.times(1, f.hold('open'));
  await f.times(1, f.order(today));
  await f.times(1, f.transfer('inTransit'));
  await f.times(1, f.request('nok', 'awaiting_approval'));
  await f.times(1, f.request('nok', 'approved'));
  const jobs = async (roles: Partial<StockRoles>, name: string) => Object.keys(await f.see(await f.person(name, roles))).sort();
  expect(await jobs({ requester: true }, 'r1')).toEqual([]);
  expect(await jobs({ approver: true }, 'r2')).toEqual(['requestsToApprove']);
  expect(await jobs({ buyer: true }, 'r3')).toEqual(['heldDeliveries', 'requestsToOrder']);
  expect(await jobs({ receiver: true }, 'r4')).toEqual(['deliveriesDue', 'recount', 'transfersArriving']);
  // Only a receiver may post the counts, so a lead without that role isn't sent to them.
  expect(await jobs({ lead: true }, 'r5')).toEqual(['expiredLots']);
  expect(await jobs({}, 'r6')).toEqual([]);
  // The owner without stock roles, and staff who don't work at the branch.
  expect(await f.see(f.owner)).toEqual({});
  await expect(f.see(f.boss, f.otherBranchId)).rejects.toThrow();
});

it('asks only a receiver for recounts, an owner holding that role included', async () => {
  const f = await fixture();
  await f.times(1, f.item({ onHand: 1, needsRecount: true }));
  const lead = await f.person('kai', { lead: true });
  expect((await f.see(lead)).recount).toBeUndefined();
  // Room for the line is still held for them: they have other jobs there.
  expect((await lead.query(api.auth.staffAccess.myAccess, {})).stockBranchIds).toEqual([f.branchId]);
  expect((await f.see(await f.person('nok', { receiver: true, lead: true }))).recount).toEqual(shown(1));
  const staffGrantId = await f.t.run(async ctx => (await ctx.db.query('staffGrants').filter(q => q.eq(q.field('role'), 'owner')).first())!._id);
  await f.owner.mutation(stock.setGrant, { branchId: f.branchId, staffGrantId, roles: { ...emptyStockRoles, receiver: true }, expectedRevision: 0 });
  expect((await f.see(f.owner)).recount).toEqual(shown(1));
});

it('tells sign-in where a person holds a stock role, so Today knows to hold the line before it answers', async () => {
  const f = await fixture();
  const signedIn = (who: Fixture['boss']) => who.query(api.auth.staffAccess.myAccess, {});
  expect((await signedIn(f.boss)).stockBranchIds).toEqual([f.branchId]);
  const nok = await signedIn(await f.person('nok', { receiver: true }));
  expect(nok.stockBranchIds).toEqual([f.branchId]);
  expect(nok.capabilities.stock).toBe(true);
  // A manager and an owner without a role: no room is held for them.
  expect((await signedIn(await f.person('bea', {}, 'manager'))).stockBranchIds).toBeUndefined();
  expect((await signedIn(f.owner)).stockBranchIds).toBeUndefined();
});

describe('the approvals bell', () => {
  const waiting = (who: Fixture['boss'], branchId: Id<'branches'>) => who.query(api.commerce.stockToday.requestsWaiting, { branchId });

  it('gives an approver Today’s number, never counting their own, and nobody else anything', async () => {
    const f = await fixture();
    expect(await waiting(f.boss, f.branchId)).toBeNull();
    await f.times(2, f.request('boss', 'awaiting_approval'));
    expect(await waiting(f.boss, f.branchId)).toBeNull();
    await f.times(3, f.request('nok', 'awaiting_approval'));
    expect(await waiting(f.boss, f.branchId)).toEqual({ count: 3, more: false });
    expect((await f.see()).requestsToApprove).toEqual({ count: 3, more: false });
    for (const [name, roles] of [['r1', { requester: true }], ['r2', { buyer: true }], ['r3', {}]] as const) {
      expect(await waiting(await f.person(name, roles), f.branchId)).toBeNull();
    }
    // The owner without the approver role here has nothing to approve from this link either.
    expect(await waiting(f.owner, f.branchId)).toBeNull();
    await expect(waiting(f.boss, f.otherBranchId)).rejects.toThrow();
  });
});

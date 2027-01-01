// @vitest-environment edge-runtime
import { afterEach, describe, expect, it, vi } from 'vitest';
import { packageDesk } from '../../tests/support/package-desk-fixture';
import { bangkok } from '../../tests/support/voucher-desk-fixture';
import { api } from '../_generated/api';
import type { Id } from '../_generated/dataModel';
import { insertFixture } from '../testing/completeFixture.test-support';
import { commissionSetup, resetCommission } from '../testing/staffCommission.test-support';

/** What is left of December, asked on Today in January: a row for each thing in use, done or not. */
vi.setConfig({ testTimeout: 30_000 });
const { left } = api.marketing.monthEnd;
type Desk = Awaited<ReturnType<typeof packageDesk>>;
afterEach(resetCommission);

const JANUARY = bangkok('2027-01-01T09:00:00');
const rows = async (who: Desk['owner'], month = '2026-12') => Object.fromEntries((await who.query(left, { month })).map(({ key, ...row }) => [key, row]));
const done = { left: 0, more: false };
const count = (s: Desk, day: string) => s.t.run(ctx => ctx.db.insert('cashCounts', {
  day, sequence: 1, counted: 0, float: 0, methods: [], countedBy: 'owner', countedByEmail: 'owner@example.com', at: 1, clientKey: day,
}));

describe('rows of what is not in use', () => {
  it('are not there: only visits and bills, which every month has', async () => {
    const s = await packageDesk();
    await s.t.run(async ctx => { for (const level of await ctx.db.query('stockLevels').collect()) await ctx.db.delete(level._id); });
    expect(await rows(s.owner)).toEqual({ visits: done, bills: done });
    vi.stubEnv('CUSTOMER_VISIT_ENABLED', 'true');
    vi.stubEnv('AFFILIATE_PROGRAMME_ENABLED', 'true');
    // Partners only in a month that had a statement.
    expect(await rows(s.owner)).toEqual({ visits: done, bills: done, papers: done });
  });
});

describe('visits and bills', () => {
  it('counts what was left open in December, not what is January\'s, and opens the oldest', async () => {
    const s = await packageDesk();
    const visit = (start: number, more: { attendeeId?: Id<'customers'> } = {}) => s.t.run(async ctx => {
      const service = (await ctx.db.get(s.services.thai))!;
      return insertFixture(ctx, 'appointments', {
        serviceId: service._id, staffId: s.therapist, guestName: 'Guest', guestPhone: '', status: 'booked', paymentStatus: 'unpaid', start, end: start + 3_600_000,
        blockedUntil: start + 3_600_000, source: 'admin', price: service.price, currency: 'THB', confirmationCode: `V${start}`, accessToken: `v${start}`, createdAt: 1, ...more,
      });
    });
    const first = await visit(bangkok('2026-12-28T10:00:00'));
    await visit(bangkok('2026-12-31T22:00:00'));
    // Over midnight: it ends in January, so it is January's.
    await visit(bangkok('2026-12-31T23:30:00'));
    await visit(bangkok('2026-11-30T10:00:00'));
    const gone = await s.guest('Mia');
    await visit(bangkok('2026-12-29T10:00:00'), { attendeeId: gone });
    await s.t.run(ctx => ctx.db.patch(gone, { erasingAt: 5 }));

    s.at(bangkok('2026-12-31T23:59:00'));
    const old = await s.bill(300_00);
    await s.bill(200_00);
    s.at(bangkok('2027-01-01T00:01:00'));
    await s.bill(100_00);
    expect(await rows(s.owner)).toMatchObject({ visits: { left: 2, at: '2026-12-28' }, bills: { left: 2, at: old } });

    await s.pay(old);
    await s.t.run(ctx => ctx.db.patch(first, { status: 'completed' }));
    expect(await rows(s.owner)).toMatchObject({ visits: { left: 1, at: '2026-12-31' }, bills: { left: 1 } });
    // The month after asks about its own.
    expect(await rows(s.owner, '2027-01')).toMatchObject({ visits: { left: 1, at: '2026-12-31' }, bills: { left: 1 } });
  });

  it('says "+" past a hundred', async () => {
    const s = await packageDesk();
    const bill = await s.bill(300_00);
    await s.t.run(async ctx => {
      const { status, itemCount, hasItems, total, currency, createdBy, createdAt, updatedAt, revision, due } = (await ctx.db.get(bill))!;
      const row = { status, itemCount, hasItems, total, currency, createdBy, createdAt, updatedAt, revision, due };
      for (let n = 0; n < 100; n++) await ctx.db.insert('orders', { ...row, orderNumber: 1_000 + n });
    });
    expect((await rows(s.owner)).bills).toMatchObject({ left: 100, more: true });
  });
});

describe('the drawer', () => {
  it('asks for every day from the first one it was ever counted on, and for none in a month nobody counted', async () => {
    const s = await packageDesk();
    await count(s, '2026-12-29');
    await count(s, '2026-12-31');
    s.at(JANUARY);
    expect((await rows(s.owner)).counts).toEqual({ left: 1, more: false, at: '2026-12-30' });
    await count(s, '2026-12-30');
    expect((await rows(s.owner)).counts).toEqual(done);
    // Counted in December, given up in January; before the first count nothing is asked either.
    expect(await rows(s.owner, '2027-01')).not.toHaveProperty('counts');
    expect(await rows(s.owner, '2026-11')).not.toHaveProperty('counts');
    // A whole month from its first day on.
    await count(s, '2027-01-02');
    expect((await rows(s.owner, '2027-01')).counts).toEqual({ left: 30, more: false, at: '2027-01-01' });
  });
});

describe('stock', () => {
  const session = (s: Desk, branchId: Id<'branches'>, postedAt?: number) => s.t.run(ctx => ctx.db.insert('stockCountSessions', {
    branchId, scope: { kind: 'branch' }, blind: true, salesMode: 'keep', state: postedAt ? 'posted' : 'review', open: !postedAt, recountUnits: 0, createdBy: 'owner', createdByLabel: 'Owner',
    startedAt: postedAt ?? 1, lastActivityAt: 1, totals: { lines: 1, counted: 1, changed: 0, overRule: 0 }, postedLines: 1, skippedLines: 0, revision: 0, ...(postedAt ? { postedAt } : {}),
  }));

  it('names the branches with stock that finished no count since the 1st', async () => {
    const s = await packageDesk();
    await s.t.run(async ctx => {
      await ctx.db.insert('stockLevels', { productId: s.robe.productId, branchId: s.branches.town, variantId: s.robe.small, onHand: 3, revision: 0 });
    });
    s.at(JANUARY);
    const [main, town] = await s.t.run(async ctx => [(await ctx.db.get(s.branches.main))!.name, (await ctx.db.get(s.branches.town))!.name]);
    await session(s, s.branches.main, bangkok('2026-11-30T23:59:00'));
    await session(s, s.branches.town);
    expect((await rows(s.owner)).stock).toEqual({ left: 2, more: false, branches: [main, town] });
    // On the last evening, or on the 1st of the new month: both close December.
    await session(s, s.branches.main, bangkok('2026-12-31T21:00:00'));
    expect((await rows(s.owner)).stock).toEqual({ left: 1, more: false, branches: [town] });
    await session(s, s.branches.town, JANUARY);
    expect((await rows(s.owner)).stock).toEqual(done);
  });

  it('counts items without a cost only once stock is valued', async () => {
    const s = await packageDesk();
    await s.t.run(async ctx => {
      const value = { branchId: s.branches.main, quantity: 1, value: 0, estimatedQty: 0, missingQty: 1, estimatedRows: 0, missingRows: 1, method: 'fifo' as const, revision: 0 };
      await ctx.db.insert('stockValues', { ...value, variantId: s.robe.small, needsCost: true });
      await ctx.db.insert('stockValues', { ...value, variantId: s.robe.large, needsCost: false });
    });
    expect(await rows(s.owner)).not.toHaveProperty('costs');
    await s.t.run(async ctx => {
      const row = (await ctx.db.query('commerceSettings').first())!;
      await ctx.db.patch(row._id, { stockCosting: { method: 'fifo', startedAt: 1, changes: [] } });
    });
    expect((await rows(s.owner)).costs).toEqual({ left: 1, more: false });
  });
});

describe('partners and papers', () => {
  it('counts statements up to the month\'s end that wait for their money, and papers from before it', async () => {
    const s = await packageDesk();
    vi.stubEnv('AFFILIATE_PROGRAMME_ENABLED', 'true');
    vi.stubEnv('CUSTOMER_VISIT_ENABLED', 'true');
    const affiliateId = await s.t.run(async ctx => {
      const campaignId = await ctx.db.insert('marketingCampaigns', { name: 'Partners', source: 'affiliate', medium: 'partner', status: 'active', createdAt: 1, updatedAt: 1, updatedByEmail: 'owner@example.com' });
      return ctx.db.insert('marketingAffiliates', { name: 'Partner', slug: 'partner', campaignId, status: 'active', createdAt: 1, updatedAt: 1, updatedByEmail: 'owner@example.com' });
    });
    const statement = (periodTo: string, status: 'closed' | 'paid') => s.t.run(ctx => ctx.db.insert('affiliateStatements', {
      affiliateId, periodFrom: `${periodTo.slice(0, 7)}-01`, periodTo, status, createdAt: 1, revision: 0, commission: 1, reversals: 0, carriedIn: 0, gross: 1, net: 1, checks: [], checkedAt: 1,
      programVersion: 1, minPayout: 0, carryOver: false, payBy: '2027-01-15', lineCount: 1,
    }));
    const gap = (key: string, at: number, kind: 'copy' | 'creditNote') => s.t.run(ctx => ctx.db.insert('paperGaps', { key, kind, state: 'retry', tries: 1, at, triedAt: at }));
    await gap('one', bangkok('2026-12-31T23:59:00'), 'copy');
    await gap('two', bangkok('2027-01-01T00:00:00'), 'copy');
    await gap('three', bangkok('2026-12-05T10:00:00'), 'creditNote');
    const december = await statement('2026-12-31', 'closed');
    await statement('2026-11-30', 'closed');
    await statement('2027-01-31', 'closed');
    // A credit note is asked for only where tax papers are made.
    expect(await rows(s.owner)).toMatchObject({ partners: { left: 2 }, papers: { left: 1 } });
    vi.stubEnv('TAX_DOCUMENTS_ENABLED', 'true');
    expect(await rows(s.owner)).toMatchObject({ papers: { left: 2 } });
    await s.t.run(async ctx => { for (const row of await ctx.db.query('affiliateStatements').collect()) if (row.periodTo < '2027') await ctx.db.patch(row._id, { status: 'paid' }); });
    expect((await rows(s.owner)).partners).toEqual(done);
    await s.t.run(ctx => ctx.db.delete(december));
    expect(await rows(s.owner)).not.toHaveProperty('partners');
  });
});

describe('staff pay', () => {
  it('follows the month from open to closed to paid, with the lines nobody earns on', async () => {
    const s = await commissionSetup();
    const sale = await s.owner.mutation(api.pos.commands.addItem.addItem, { item: { kind: 'service', serviceId: s.serviceId } });
    await s.pay(sale.orderId);
    vi.setSystemTime(JANUARY);
    expect(await rows(s.owner as never)).toMatchObject({ sellers: { left: 1 }, payClosed: { left: 1 }, payPaid: { left: 1 } });
    vi.setSystemTime(bangkok('2027-01-05T09:00:00'));
    await s.owner.mutation(api.services.pay.months.close, { month: '2026-12', expectedRevision: 0 });
    expect(await rows(s.owner as never)).toMatchObject({ payClosed: done, payPaid: { left: 1 } });
    await s.owner.mutation(api.services.pay.months.markPaid, { month: '2026-12', expectedRevision: 1 });
    expect(await rows(s.owner as never)).toMatchObject({ payClosed: done, payPaid: done });
    // Nobody worked here yet in a month before.
    expect(await rows(s.owner as never, '2026-10')).not.toHaveProperty('payClosed');
    vi.stubEnv('STAFF_PAY_ENABLED', '');
    const off = await rows(s.owner as never);
    for (const key of ['sellers', 'payClosed', 'payPaid']) expect(off).not.toHaveProperty(key);
  });
});

it('answers only the owner: not a manager, a cashier, somebody of another branch or somebody with bookings only', async () => {
  const s = await packageDesk();
  await s.t.run(async ctx => {
    const person = (who: string, more: object) => ctx.db.insert('staffGrants', { branchIds: [s.branches.town], role: 'manager', email: `${who}@example.com`, tokenIdentifier: who, createdAt: 1, updatedAt: 1, updatedByEmail: 'owner@example.com', ...more });
    await person('elsewhere', {});
    await person('bookings', { branchIds: [s.branches.main], customerAccess: ['book'] });
  });
  const as = (who: string) => s.t.withIdentity({ email: `${who}@example.com`, tokenIdentifier: who, emailVerified: true });
  for (const who of [s.manager, s.cashier, as('elsewhere'), as('bookings')]) await expect(who.query(left, { month: '2026-12' })).rejects.toThrow();
  await expect(s.owner.query(left, { month: 'December' })).rejects.toThrow('Choose a month.');
});

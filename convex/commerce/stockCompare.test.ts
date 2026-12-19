// @vitest-environment edge-runtime
import { convexTest } from 'convex-test';
import { expect, it } from 'vitest';
import { api } from '../_generated/api';
import type { Id } from '../_generated/dataModel';
import schema from '../schema';
import { asTestOwner, seedTestBranch } from '../testing/staff.test-support';
import { requireStaff } from '../auth/model';
import { READ_BUDGET_RANGES, readBudget } from '../lib/readBudget';
import { COMPARE_BRANCH_LIMIT, COMPARE_PAGE_MAX, COMPARE_TRANSIT_LIMIT, compareBalances } from './private/stockCompareReads';
import { stockPage } from './private/stockOperations';
import { writeStockMovement } from './private/stockLedger';

const modules = import.meta.glob('/convex/**/*.ts');
const compare = api.commerce.stockCompare;
const stock = api.commerce.stock;
const transfers = api.commerce.stockExpansion;
const first = { numItems: COMPARE_PAGE_MAX, cursor: null };

type Roles = { requester?: boolean; approver?: boolean; buyer?: boolean; receiver?: boolean; lead?: boolean };
const roles = (granted: Roles) => ({ requester: false, approver: false, buyer: false, receiver: false, lead: false, ...granted });

async function setup() {
  const t = convexTest(schema, modules);
  const owner = await asTestOwner(t, { email: 'owner@example.com', emailVerified: true, tokenIdentifier: 'issuer|owner' });
  const ids = await t.run(async ctx => {
    const beach = await seedTestBranch(ctx, 'beach');
    const hills = await seedTestBranch(ctx, 'hills');
    const secret = await seedTestBranch(ctx, 'secret-vault');
    const ownerGrant = (await ctx.db.query('staffGrants').withIndex('by_email', q => q.eq('email', 'owner@example.com')).unique())!;
    for (const branchId of [beach, hills, secret]) {
      await ctx.db.insert('stockGrants', {
        staffGrantId: ownerGrant._id, branchId, roles: roles({ requester: true, approver: true, buyer: true, receiver: true, lead: true }),
        revision: 1, changedBy: 'seed', changedAt: 1,
      });
    }
    return { beach, hills, secret };
  });
  return { t, owner, ...ids };
}

type Fixture = Awaited<ReturnType<typeof setup>>;

/** A cashier assigned to `assigned` with a stock role only at the branches in `granted`. */
async function viewer(
  { t, ...branches }: Pick<Fixture, 't' | 'beach' | 'hills' | 'secret'>,
  name: string, assigned: (keyof typeof branches)[], granted: Partial<Record<keyof typeof branches, Roles>>,
) {
  await t.run(async ctx => {
    const grantId = await ctx.db.insert('staffGrants', {
      email: `${name}@example.com`, role: 'cashier', tokenIdentifier: `issuer|${name}`,
      branchIds: assigned.map(key => branches[key]), createdAt: 1, updatedAt: 1, updatedByEmail: 'owner@example.com',
    });
    for (const [key, granting] of Object.entries(granted) as [keyof typeof branches, Roles][]) {
      await ctx.db.insert('stockGrants', {
        staffGrantId: grantId, branchId: branches[key], roles: roles(granting), revision: 1, changedBy: 'seed', changedAt: 1,
      });
    }
  });
  return t.withIdentity({ email: `${name}@example.com`, emailVerified: true, tokenIdentifier: `issuer|${name}` });
}

async function item(f: Fixture, name: string, sku: string) {
  const productId = await f.owner.mutation(stock.saveProduct, {
    branchId: f.beach, name, vatProfile: 'standard', variants: [{ label: 'Default', sku, price: 10_000 }],
  });
  return (await f.owner.query(stock.getProduct, { branchId: f.beach, productId }))!.variants[0]._id;
}

const onHand = (f: Fixture, branchId: Id<'branches'>, variantId: Id<'productVariants'>, delta: number) =>
  f.t.run(ctx => writeStockMovement(ctx, { branchId, variantId, delta, kind: 'opening', sourceKey: `seed:${branchId}:${variantId}`, actor: 'seed' }));
const onOrder = (f: Fixture, branchId: Id<'branches'>, variantId: Id<'productVariants'>, quantity: number) =>
  f.t.run(ctx => ctx.db.insert('stockIncoming', { branchId, variantId, quantity }));

it('never shows a branch the viewer cannot read: not its name, units or id', async () => {
  const f = await setup();
  const aloe = await item(f, 'Aloe gel', 'ALOE-1');
  await onHand(f, f.beach, aloe, 5);
  await onHand(f, f.hills, aloe, 2);
  await onHand(f, f.secret, aloe, 987);
  await onOrder(f, f.secret, aloe, 654);

  // Assigned to two of the three branches.
  const twoOfThree = await viewer(f, 'two', ['beach', 'hills'], { beach: { receiver: true }, hills: { requester: true } });
  // Assigned to all three, but holds a stock role at two of them only.
  const roleAtTwo = await viewer(f, 'roles', ['beach', 'hills', 'secret'], { beach: { receiver: true }, hills: { lead: true } });
  // An owner reads the branches they hold a stock role at, not every branch.
  await f.t.run(async ctx => {
    const grant = (await ctx.db.query('staffGrants').withIndex('by_email', q => q.eq('email', 'owner@example.com')).unique())!;
    const row = (await ctx.db.query('stockGrants').withIndex('by_branch_staff', q => q.eq('branchId', f.secret).eq('staffGrantId', grant._id)).unique())!;
    await ctx.db.delete(row._id);
  });

  for (const who of [twoOfThree, roleAtTwo, f.owner]) {
    const listed = await who.query(compare.branches, {});
    expect(listed.branches.map(branch => branch.name)).toEqual(['beach', 'hills']);
    const result = await who.query(compare.balances, { paginationOpts: first });
    expect(result.page).toHaveLength(1);
    expect(result.page[0].cells.map(cell => cell.branchId)).toEqual([f.beach, f.hills]);
    const everything = JSON.stringify([listed, result]);
    for (const hidden of [f.secret, 'secret-vault', '987', '654']) expect(everything, `leaks ${hidden}`).not.toContain(hidden);
  }
});

it('lists nothing for a viewer who reads fewer than two branches', async () => {
  const f = await setup();
  const aloe = await item(f, 'Aloe gel', 'ALOE-1');
  await onHand(f, f.beach, aloe, 5);
  const one = await viewer(f, 'one', ['beach', 'hills'], { beach: { receiver: true } });
  const none = await viewer(f, 'none', ['beach', 'hills'], {});
  for (const who of [one, none]) {
    const listed = await who.query(compare.branches, {});
    expect(listed.branches.length).toBeLessThan(2);
    // The branch they do read stays out of the grid too: there is nothing to compare with.
    await expect(who.query(compare.balances, { paginationOpts: first })).resolves.toMatchObject({ page: [], isDone: true });
  }
  expect((await none.query(compare.branches, {})).branches).toEqual([]);
});

it('shows each cell as the single-branch Balances list does, plus transfers in transit', async () => {
  const f = await setup();
  const aloe = await item(f, 'Aloe gel', 'ALOE-1');
  const salt = await item(f, 'Sea salt', 'SALT-1');
  await onHand(f, f.beach, aloe, 9);
  await onHand(f, f.hills, aloe, 2);
  await onHand(f, f.beach, salt, 4);
  await onOrder(f, f.hills, aloe, 6);
  await onOrder(f, f.beach, salt, 1);
  const who = await viewer(f, 'two', ['beach', 'hills'], { beach: { receiver: true, requester: true }, hills: { receiver: true } });

  // Beach sends 5 Aloe to Hills; Hills receives 2 of them.
  const transferId = await f.owner.mutation(transfers.createTransfer, {
    originId: f.beach, destinationId: f.hills, requestId: 'to-hills', lines: [{ variantId: aloe, quantity: 5 }],
  });
  await f.owner.mutation(transfers.sendTransfer, { transferId, revision: 0 });
  const detail = (await f.owner.query(transfers.transferDetail, { transferId, branchId: f.hills }))!;
  await f.owner.mutation(transfers.receiveTransfer, { transferId, requestId: 'got-2', lines: [{ lineId: detail.lines[0]._id, quantity: 2 }] });

  const { page } = await who.query(compare.balances, { paginationOpts: first });
  expect(page.map(row => row.productName).sort()).toEqual(['Aloe gel', 'Sea salt']);
  for (const row of page) {
    for (const cell of row.cells) {
      const single = (await who.query(stock.listBalances, { branchId: cell.branchId, paginationOpts: first, includeReorderPoint: true }))
        .page.find(candidate => candidate.variantId === row.variantId)!;
      expect({ onHand: cell.onHand, onOrder: cell.onOrder, hasBalance: cell.hasBalance, needsRecount: cell.needsRecount })
        .toEqual({ onHand: single.onHand, onOrder: single.onOrder, hasBalance: single.hasBalance, needsRecount: single.needsRecount });
    }
  }
  const cells = Object.fromEntries(page.flatMap(row => row.cells.map(cell => [`${row.productName}:${cell.branchId === f.beach ? 'beach' : 'hills'}`, cell])));
  // Beach sent 5: 4 on hand left. Hills holds 2 + 2 received, with 3 still in transit and 6 on order.
  expect(cells['Aloe gel:beach']).toMatchObject({ onHand: 4, onOrder: 0, inTransit: 0 });
  expect(cells['Aloe gel:hills']).toMatchObject({ onHand: 4, onOrder: 6, inTransit: 3 });
  expect(cells['Sea salt:hills']).toMatchObject({ onHand: 0, onOrder: 0, inTransit: 0, hasBalance: false });
  // Nothing in the answer is money.
  expect(Object.keys(cells['Aloe gel:hills']).filter(key => /cost|value|price|amount/i.test(key))).toEqual([]);
  expect(Object.keys(page[0]).filter(key => /cost|value|price|amount/i.test(key))).toEqual([]);
});

it('names the branches a viewer may send from', async () => {
  const f = await setup();
  const who = await viewer(f, 'two', ['beach', 'hills'], { beach: { requester: true }, hills: { receiver: true } });
  expect((await who.query(compare.branches, {})).branches).toMatchObject([
    { name: 'beach', canSendFrom: true, active: true }, { name: 'hills', canSendFrom: false, active: true },
  ]);
  await f.t.run(ctx => ctx.db.patch(f.beach, { state: 'suspended' }));
  const listed = (await who.query(compare.branches, {})).branches;
  expect(listed).toMatchObject([{ name: 'beach', canSendFrom: false, active: false }, { name: 'hills' }]);
});

it('pages stably by item and caps the page size', async () => {
  const f = await setup();
  const variants: Id<'productVariants'>[] = [];
  for (let n = 0; n < 7; n++) variants.push(await item(f, `Item ${n}`, `SKU-${n}`));
  for (const variantId of variants) await onHand(f, f.beach, variantId, 1);
  const who = await viewer(f, 'two', ['beach', 'hills'], { beach: { receiver: true }, hills: { receiver: true } });

  async function walk() {
    const seen: string[] = [];
    let cursor: string | null = null;
    for (let guard = 0; guard < 10; guard++) {
      const result: Awaited<ReturnType<typeof who.query<typeof compare.balances>>> = await who.query(compare.balances, { paginationOpts: { numItems: 3, cursor } });
      expect(result.page.length).toBeLessThanOrEqual(3);
      seen.push(...result.page.map(row => row.variantId));
      if (result.isDone) return seen;
      cursor = result.continueCursor;
    }
    throw new Error('Paging did not finish');
  }
  const once = await walk();
  expect(new Set(once).size).toBe(7);
  expect([...once].sort()).toEqual([...variants].sort());
  expect(await walk()).toEqual(once);
  await expect(who.query(compare.balances, { paginationOpts: { numItems: COMPARE_PAGE_MAX + 1, cursor: null } })).rejects.toThrow();
});

it('searches by name and SKU', async () => {
  const f = await setup();
  const aloe = await item(f, 'Aloe gel', 'ALOE-1');
  await item(f, 'Sea salt', 'SALT-1');
  await onHand(f, f.beach, aloe, 1);
  const who = await viewer(f, 'two', ['beach', 'hills'], { beach: { receiver: true }, hills: { receiver: true } });
  const named = await who.query(compare.balances, { paginationOpts: first, search: 'sea salt' });
  expect(named.page.map(row => row.productName)).toEqual(['Sea salt']);
  const bySku = await who.query(compare.balances, { paginationOpts: first, search: 'aloe-1' });
  expect(bySku.page.map(row => row.variantId)).toEqual([aloe]);
});

it('lists low and out items with the single-branch thresholds, once each', async () => {
  const f = await setup();
  const low = await item(f, 'Low item', 'LOW-1');
  const out = await item(f, 'Out item', 'OUT-1');
  const fine = await item(f, 'Fine item', 'FINE-1');
  const noPoint = await item(f, 'No point', 'NONE-1');
  for (const [branchId, variantId, units] of [
    [f.beach, low, 3], [f.hills, low, 3], [f.beach, out, 0], [f.hills, out, 4], [f.beach, fine, 20], [f.beach, noPoint, 0],
  ] as const) await onHand(f, branchId, variantId, units);
  const point = (branchId: Id<'branches'>, variantId: Id<'productVariants'>, quantity: number) =>
    f.owner.mutation(stock.setReorderPoint, { branchId, variantId, quantity, expectedRevision: 0 });
  // Low at both branches (listed once); out at Beach only; fine above its point.
  await point(f.beach, low, 5);
  await point(f.hills, low, 3);
  await point(f.beach, out, 2);
  await point(f.beach, fine, 5);
  const who = await viewer(f, 'two', ['beach', 'hills'], { beach: { receiver: true, lead: true }, hills: { receiver: true } });

  const names = async (filter: 'low' | 'out' | 'all') =>
    (await who.query(compare.balances, { paginationOpts: first, filter })).page.map(row => row.productName).sort();
  expect(await names('low')).toEqual(['Low item', 'Out item']);
  expect(await names('out')).toEqual(['Out item']);
  expect((await names('all'))).toEqual(['Fine item', 'Low item', 'No point', 'Out item']);
  // The single-branch Low stock view lists the same items at Beach.
  const single = await who.query(stock.listBalances, { branchId: f.beach, paginationOpts: first, lowOnly: true });
  expect(single.page.map(row => row.productName).sort()).toEqual(['Low item', 'Out item']);
  await expect(who.query(compare.balances, { paginationOpts: first, filter: 'low', search: 'low' })).rejects.toThrow();

  // A reorder point that only exists at a branch the viewer cannot read never lists an item.
  const hidden = await viewer(f, 'hidden', ['beach', 'hills', 'secret'], { beach: { receiver: true }, hills: { receiver: true } });
  await point(f.secret, fine, 500);
  await f.t.run(ctx => writeStockMovement(ctx, { branchId: f.secret, variantId: fine, delta: 1, kind: 'opening', sourceKey: 'secret', actor: 'seed' }));
  expect((await hidden.query(compare.balances, { paginationOpts: first, filter: 'low' })).page.map(row => row.productName).sort())
    .toEqual(['Low item', 'Out item']);
});

it('says when in-transit transfers are past what one read counts', async () => {
  const f = await setup();
  const aloe = await item(f, 'Aloe gel', 'ALOE-1');
  const who = await viewer(f, 'two', ['beach', 'hills'], { beach: { receiver: true }, hills: { receiver: true } });
  const sent = (n: number) => f.t.run(async ctx => {
    for (let i = 0; i < n; i++) {
      const id = await ctx.db.insert('stockTransfers', {
        originId: f.beach, destinationId: f.hills, sourceKey: `bulk:${i}`, state: 'inTransit', createdBy: 'seed', createdAt: i,
      });
      await ctx.db.insert('stockTransferLines', { transferId: id, variantId: aloe, quantity: 2, received: 0, allocations: [], receivedLots: [] });
    }
  });
  await sent(COMPARE_TRANSIT_LIMIT);
  let cells = (await who.query(compare.balances, { paginationOpts: first })).page[0].cells;
  expect(cells.find(cell => cell.branchId === f.hills)).toMatchObject({ inTransit: COMPARE_TRANSIT_LIMIT * 2 });
  expect(cells.some(cell => cell.transitMore)).toBe(false);
  await f.t.run(ctx => ctx.db.insert('stockTransfers', {
    originId: f.beach, destinationId: f.hills, sourceKey: 'bulk:over', state: 'inTransit', createdBy: 'seed', createdAt: 99,
  }));
  cells = (await who.query(compare.balances, { paginationOpts: first })).page[0].cells;
  expect(cells.find(cell => cell.branchId === f.hills)).toMatchObject({ transitMore: true });
  expect(cells.find(cell => cell.branchId === f.beach)?.transitMore).toBeUndefined();
});

it('caps the columns and says so', async () => {
  const f = await setup();
  await f.t.run(async ctx => {
    const grant = (await ctx.db.query('staffGrants').withIndex('by_email', q => q.eq('email', 'owner@example.com')).unique())!;
    for (let n = 0; n < COMPARE_BRANCH_LIMIT; n++) {
      const branchId = await seedTestBranch(ctx, `extra-${String(n).padStart(2, '0')}`);
      await ctx.db.insert('stockGrants', {
        staffGrantId: grant._id, branchId, roles: roles({ receiver: true }), revision: 1, changedBy: 'seed', changedAt: 1,
      });
    }
  });
  const listed = await f.owner.query(compare.branches, {});
  expect(listed.branches).toHaveLength(COMPARE_BRANCH_LIMIT);
  expect(listed.capped).toBe(true);
  const aloe = await item(f, 'Aloe gel', 'ALOE-1');
  const { page } = await f.owner.query(compare.balances, { paginationOpts: first });
  expect(page.find(row => row.variantId === aloe)!.cells).toHaveLength(COMPARE_BRANCH_LIMIT);
});

it('pages Low across branches whose cleared reorder points sit before another real one', async () => {
  const f = await setup();
  const items: Id<'productVariants'>[] = [];
  for (let n = 0; n < 3; n++) items.push(await item(f, `Item ${n}`, `SKU-${n}`));
  for (const variantId of items) {
    await onHand(f, f.beach, variantId, 8);
    // A point set and then cleared keeps its row, with no quantity.
    await f.owner.mutation(stock.setReorderPoint, { branchId: f.beach, variantId, quantity: 5, expectedRevision: 0 });
    await f.owner.mutation(stock.setReorderPoint, { branchId: f.beach, variantId, quantity: null, expectedRevision: 1 });
  }
  await onHand(f, f.hills, items[2], 1);
  await f.owner.mutation(stock.setReorderPoint, { branchId: f.hills, variantId: items[2], quantity: 3, expectedRevision: 0 });
  const who = await viewer(f, 'two', ['beach', 'hills'], { beach: { receiver: true }, hills: { receiver: true } });

  const seen: string[] = [];
  let cursor: string | null = null;
  for (let guard = 0; guard < 10; guard++) {
    const result: Awaited<ReturnType<typeof who.query<typeof compare.balances>>> = await who.query(compare.balances, { paginationOpts: { numItems: 2, cursor }, filter: 'low' });
    seen.push(...result.page.map(row => row.variantId));
    if (result.isDone) break;
    cursor = result.continueCursor;
  }
  expect(seen).toEqual([items[2]]);
});

it('does not list an item with a reorder point that was never stocked at the branch', async () => {
  const f = await setup();
  const fresh = await item(f, 'Fresh item', 'FRESH-1');
  const stocked = await item(f, 'Stocked item', 'STOCKED-1');
  await onHand(f, f.hills, fresh, 9);
  await onHand(f, f.beach, stocked, 1);
  await f.owner.mutation(stock.setReorderPoint, { branchId: f.beach, variantId: fresh, quantity: 5, expectedRevision: 0 });
  await f.owner.mutation(stock.setReorderPoint, { branchId: f.beach, variantId: stocked, quantity: 5, expectedRevision: 0 });
  const who = await viewer(f, 'two', ['beach', 'hills'], { beach: { receiver: true }, hills: { receiver: true } });

  for (const filter of ['low', 'out'] as const) {
    const names = (await who.query(compare.balances, { paginationOpts: first, filter })).page.map(row => row.productName);
    expect(names, filter).toEqual(filter === 'low' ? ['Stocked item'] : []);
  }
  // Balances' Low stock view leaves it out too, and its cell carries no alert.
  expect((await who.query(stock.listBalances, { branchId: f.beach, paginationOpts: first, lowOnly: true })).page.map(row => row.productName)).toEqual(['Stocked item']);
  const all = (await who.query(compare.balances, { paginationOpts: first })).page.find(row => row.variantId === fresh)!;
  expect(all.cells.find(cell => cell.branchId === f.beach)).toMatchObject({ hasBalance: false, reorderPoint: 5, alert: null });
});

/** Branches an owner lists but holds no stock role at, added to the budget test. */
const NO_ROLE_BRANCHES = 50;

it('stays inside the read budget at the column cap, a full page, a full transit list and many branches without a role', async () => {
  const f = await setup();
  await f.t.run(async ctx => {
    const grant = (await ctx.db.query('staffGrants').withIndex('by_email', q => q.eq('email', 'owner@example.com')).unique())!;
    for (let n = 0; n < COMPARE_BRANCH_LIMIT - 3; n++) {
      const branchId = await seedTestBranch(ctx, `extra-${String(n).padStart(2, '0')}`);
      await ctx.db.insert('stockGrants', { staffGrantId: grant._id, branchId, roles: roles({ receiver: true }), revision: 1, changedBy: 'seed', changedAt: 1 });
    }
    // Many more branches the owner lists but holds no stock role at: each costs one grant read, none is shown.
    for (let n = 0; n < NO_ROLE_BRANCHES; n++) await seedTestBranch(ctx, `norole-${String(n).padStart(2, '0')}`);
  });
  const variants: Id<'productVariants'>[] = [];
  for (let n = 0; n < COMPARE_PAGE_MAX; n++) variants.push(await item(f, `Item ${String(n).padStart(2, '0')}`, `SKU-${n}`));
  const { branches } = await f.owner.query(compare.branches, {});
  expect(branches).toHaveLength(COMPARE_BRANCH_LIMIT);
  await f.t.run(async ctx => {
    for (const { branchId } of branches) {
      for (const variantId of variants) {
        await ctx.db.insert('stockReorderPoints', { branchId, variantId, quantity: 5, revision: 1, changedBy: 'seed', changedAt: 1 });
        await writeStockMovement(ctx, { branchId, variantId, delta: 3, kind: 'opening', sourceKey: `cap:${branchId}:${variantId}`, actor: 'seed' });
      }
      // One more in transit than a read counts, each carrying a line.
      for (let i = 0; i <= COMPARE_TRANSIT_LIMIT; i++) {
        const id = await ctx.db.insert('stockTransfers', {
          originId: f.beach, destinationId: branchId, sourceKey: `cap:${branchId}:${i}`, state: 'inTransit', createdBy: 'seed', createdAt: i,
        });
        await ctx.db.insert('stockTransferLines', { transferId: id, variantId: variants[0], quantity: 1, received: 0, allocations: [], receivedLots: [] });
      }
    }
  });

  const owner = f.owner;
  for (const filter of ['all', 'low'] as const) {
    const ranges = await owner.run(async ctx => {
      const actor = await requireStaff(ctx, 'checkout', 'selectedBranch');
      const result = await compareBalances(ctx, actor, stockPage({ numItems: COMPARE_PAGE_MAX, cursor: null }), undefined, filter);
      expect(result.page.length, filter).toBeGreaterThan(0);
      return readBudget(ctx).ranges;
    });
    // Leave a quarter of the budget for the rest of a busy transaction.
    expect(ranges, filter).toBeLessThan(READ_BUDGET_RANGES * 0.75);
  }
});

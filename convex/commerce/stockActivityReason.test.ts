// @vitest-environment edge-runtime
import { expect, it } from 'vitest';
import { api } from '../_generated/api';
import type { Id } from '../_generated/dataModel';
import { allPages, countBase, addCountStaff, fakeCountTimers, seedCountItem } from '../testing/stockCount.test-support';
import { writeStockMovement } from './private/stockLedger';

fakeCountTimers();

/** Random movements through the real ledger writer; every filter is compared with a full read of the table. */
it('lists by reason exactly what a full check finds, alone and with the other filters', { timeout: 60_000 }, async () => {
  const base = await countBase();
  const { t, branchId, otherBranchId } = base;
  await t.run(ctx => addCountStaff(ctx, { email: 'boss@example.com', tokenIdentifier: 'boss', role: 'manager', branchIds: [branchId], roles: { lead: true } }));
  const boss = base.as('boss@example.com', 'boss');
  let seed = 11;
  const random = () => (seed = (seed * 48271) % 2147483647) / 2147483647;
  const pick = <T>(values: T[]) => values[Math.floor(random() * values.length)];
  const variants = await t.run(async ctx => {
    const categoryId = await ctx.db.insert('productCategories', { name: 'Shop', sort: 0 });
    const out: Id<'productVariants'>[] = [];
    for (const name of ['Robe', 'Soap']) out.push(await seedCountItem(ctx, branchId, categoryId, { name, onHand: 500 }));
    return out;
  });
  await t.run(async ctx => {
    for (let i = 0; i < 260; i++) await writeStockMovement(ctx, {
      branchId: random() < 0.15 ? otherBranchId : branchId, variantId: pick(variants), delta: pick([1, 2, -1]), kind: pick(['adjust', 'write_off']),
      sourceKey: `r:${i}`, actor: 'till', actorLabel: pick(['ann@example.com', 'ben@example.com']), createdAt: 1000 + Math.floor(random() * 500),
      reasonCode: pick(['damaged', ' Found ', 'Ｌｏｓｔ', undefined, undefined]), allowNegative: true,
    });
  });
  const all = await t.run(ctx => ctx.db.query('stockMovements').collect());
  for (const reasonCode of ['damaged', 'found', 'LOST ', 'never']) {
    for (const filter of [{}, { kind: 'adjust' as const }, { variantId: variants[0] }, { actor: 'ann' }, { from: 1100, to: 1400 }]) {
      const rows = await allPages(paginationOpts => boss.query(api.commerce.stock.listActivity, { branchId, reasonCode, ...filter, paginationOpts }));
      const wanted = reasonCode.trim().toLowerCase();
      // The slow check normalizes what is stored, so a writer that stores the code raw is caught.
      const expected = all.filter(row => row.branchId === branchId && row.reasonCode?.normalize('NFKC').toLowerCase().trim() === wanted
        && (!('kind' in filter) || row.kind === filter.kind) && (!('variantId' in filter) || row.variantId === filter.variantId)
        && (!('actor' in filter) || row.actorSearch?.includes('ann'))
        && (!('from' in filter) || (row.createdAt >= filter.from! && row.createdAt <= filter.to!)));
      const label = `${reasonCode} ${Object.keys(filter)}`;
      expect(new Set(rows.map(row => row._id)).size, label).toBe(rows.length);
      expect(rows.map(row => row._id).sort(), label).toEqual(expected.map(row => row._id).sort());
      expect(rows.map(row => row.createdAt), label).toEqual(rows.map(row => row.createdAt).sort((a, b) => b - a));
    }
  }
});

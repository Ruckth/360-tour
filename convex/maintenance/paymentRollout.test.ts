// @vitest-environment edge-runtime
import { convexTest } from 'convex-test';
import { expect, it } from 'vitest';
import { api, internal } from '../_generated/api';
import { resolveCommerceSettings } from '../commerce/model';
import schema from '../schema';
import { asTestOwner, seedTestBranch } from '../testing/staff.test-support';

const modules = import.meta.glob('/convex/**/*.ts');
const clear = internal.maintenance.paymentRollout.clear;

it('clears what the retired payment switch left on stored rows, and nothing else', async () => {
  const t = convexTest(schema, modules);
  const owner = await asTestOwner(t, { email: 'owner@example.com', emailVerified: true, tokenIdentifier: 'owner' });
  const rules = { key: 'default' as const, ...resolveCommerceSettings(null), revision: 3, unusedFullRefundDays: 9 };
  const retired = { at: 5, actor: 'owner@example.com', reason: 'Lost' };
  const ids = await t.run(async ctx => {
    await seedTestBranch(ctx);
    return {
      settings: await ctx.db.insert('commerceSettings', { ...rules, paymentsMode: 'attempts', cutoverStartedAt: 1, cutover: { pausedAt: 1, activatedAt: 2, actor: 'owner', revision: 2 } }),
      live: await ctx.db.insert('tills', { key: 'payment', paymentDeviceHash: 'live', paymentRollout: { acknowledged: { mode: 'attempts', revision: 2, at: 3 }, panels: [] } }),
      lost: await ctx.db.insert('tills', { key: 'retired', paymentDeviceHash: 'lost', paymentRollout: { retired, acknowledged: { mode: 'attempts', revision: 2, at: 3 } } }),
      plain: await ctx.db.insert('tills', { key: 'payment', paymentDeviceHash: 'plain' }),
    };
  });
  // Checkout already ignores the old fields before they are cleared.
  const before = await owner.query(api.commerce.settings.getRules, {});
  expect(before).toMatchObject({ revision: 3, terms: { unusedFullRefundDays: 9 } });
  expect(before).not.toHaveProperty('paymentsMode');

  expect(await t.mutation(clear, {})).toEqual({ settings: 1, tills: 2, next: null });
  const rows = await t.run(async ctx => ({ settings: await ctx.db.get(ids.settings), live: await ctx.db.get(ids.live), lost: await ctx.db.get(ids.lost), plain: await ctx.db.get(ids.plain) }));
  expect(rows.settings).toEqual({ ...rules, _id: ids.settings, _creationTime: expect.any(Number) });
  expect(rows.live).not.toHaveProperty('paymentRollout');
  expect(rows.lost?.paymentRollout).toEqual({ retired });
  expect(await owner.query(api.commerce.settings.getRules, {})).toEqual(before);
  expect(await t.mutation(clear, {})).toEqual({ settings: 0, tills: 0, next: null });
});

it('goes on from where it stopped when there are more tills than one run reads', async () => {
  const t = convexTest(schema, modules);
  await t.run(async ctx => {
    for (let n = 0; n < 502; n++) await ctx.db.insert('tills', { key: 'payment', paymentDeviceHash: `till-${n}`, paymentRollout: { panels: [] } });
  });
  const first = await t.mutation(clear, {});
  expect(first).toEqual({ settings: 0, tills: 500, next: expect.any(String) });
  expect(await t.mutation(clear, { cursor: first.next! })).toEqual({ settings: 0, tills: 2, next: null });
  expect(await t.run(async ctx => (await ctx.db.query('tills').collect()).filter(till => till.paymentRollout))).toEqual([]);
});

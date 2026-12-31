// @vitest-environment edge-runtime
import { convexTest } from 'convex-test';
import { expect, it } from 'vitest';
import { api } from '../_generated/api';
import schema from '../schema';
import { asTestOwner } from '../testing/staff.test-support';

const modules = import.meta.glob('/convex/**/*.ts');

it('numbers each till in the order it first opened, and shows the name a manager gives it', async () => {
  const t = convexTest(schema, modules);
  const owner = await asTestOwner(t, { email: 'owner@example.com', emailVerified: true, tokenIdentifier: 'owner' });
  // A till from before numbers were written.
  const old = await t.run((ctx) => ctx.db.insert('tills', { key: 'payment', paymentDeviceHash: 'old' }));
  const { tillId } = await owner.mutation(api.commerce.tills.acknowledge, { deviceKey: 'test-payment-device-aaaa' });
  const labels = async () => Object.fromEntries((await owner.query(api.commerce.tills.list, {})).tills.map((till) => [till.tillId, till.label]));
  expect(await labels()).toEqual({ [old]: 'Till 1', [tillId]: 'Till 2' });

  await owner.mutation(api.commerce.tills.rename, { tillId, name: ' Spa desk ' });
  expect((await labels())[tillId]).toBe('Spa desk');
  expect((await owner.query(api.pos.commands.handoverPaymentAttempt.handoverTills, { tillId: old })).tills).toEqual([{ tillId, label: 'Spa desk' }]);
  await expect(owner.mutation(api.commerce.tills.rename, { tillId, name: 'x'.repeat(31) })).rejects.toThrow('30');
  await owner.mutation(api.commerce.tills.rename, { tillId, name: '' });
  expect((await labels())[tillId]).toBe('Till 2');
});

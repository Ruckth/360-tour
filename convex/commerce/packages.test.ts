// @vitest-environment edge-runtime
import { expect, it } from 'vitest';
import { packageDesk } from '../../tests/support/package-desk-fixture';
import { refusal } from '../../tests/support/voucher-desk-fixture';
import { api } from '../_generated/api';
import { PACKAGE_SALE } from '../shared/commerce';

/** Packages for sale: who may make them, what they may hold, and what a change writes down. */
const { packages, packageProducts, packageServices, savePackage } = api.commerce.packages;
type Desk = Awaited<ReturnType<typeof packageDesk>>;
const thai5 = (s: Desk) => ({
  name: 'Thai 5', price: 5_400_00, days: 180, allowTransfer: true, onSale: true,
  contents: [{ kind: 'session' as const, units: 5, serviceIds: [s.services.thai], durationMins: [60] }],
});
const versions = (s: Desk) => s.t.run(ctx => ctx.db.query('packageVersions').collect());

it('lets a manager make one while selling is off, and shows what each part is worth alone', async () => {
  const s = await packageDesk();
  await s.settings({ saleSwitches: { sessionPackages: 'off', mixedPackages: 'off' } });
  await s.manager.mutation(savePackage, { ...thai5(s), contents: [...thai5(s).contents, { kind: 'product', units: 1, variantId: s.robe.small }, { kind: 'voucher', faceValue: 500_00 }] });
  await s.manager.mutation(savePackage, { ...thai5(s), name: 'Old', price: 1_000_00, onSale: false });
  const list = await s.manager.query(packages, {});
  expect(list).toMatchObject({ selling: { sessionPackages: 'off', mixedPackages: 'off' }, canTurnOn: false });
  expect(list.packages).toMatchObject([
    { name: 'Thai 5', onSale: true, switch: 'mixedPackages', parts: [{ kind: 'session', services: ['Thai massage'], units: 5 }, { kind: 'product' }, { kind: 'voucher' }] },
    { name: 'Old', onSale: false, switch: 'sessionPackages' },
  ]);
  expect((await s.manager.query(packageServices, {})).map(service => service.name)).toEqual(['Oil massage', 'Thai massage']);
  expect(await s.manager.query(packageProducts, { search: '' })).toMatchObject([{ variants: [{ variantId: s.robe.small }, { variantId: s.robe.large }] }]);
});

it('refuses a cashier and a visitor', async () => {
  const s = await packageDesk();
  for (const call of [() => s.cashier.query(packages, {}), () => s.cashier.query(packageServices, {}), () => s.cashier.query(packageProducts, { search: '' }), () => s.cashier.mutation(savePackage, thai5(s)), () => s.t.mutation(savePackage, thai5(s))]) {
    await expect(call()).rejects.toThrow();
  }
  expect(await versions(s)).toEqual([]);
});

it('keeps every version, writes who changed what, and refuses a change made on an old screen', async () => {
  const s = await packageDesk();
  const { packageId } = await s.manager.mutation(savePackage, thai5(s));
  const dearer = { ...thai5(s), packageId, expectedRevision: 1, price: 6_000_00 };
  expect(await s.manager.mutation(savePackage, dearer)).toEqual({ packageId, revision: 2 });
  await expect(s.owner.mutation(savePackage, { ...dearer, price: 100_00 })).rejects.toThrow();
  expect(await s.manager.mutation(savePackage, { ...dearer, expectedRevision: 2 })).toEqual({ packageId, revision: 2 });
  // Off sale is no new version: it changes nothing the package holds.
  await s.manager.mutation(savePackage, { ...dearer, expectedRevision: 2, onSale: false });
  expect((await versions(s)).map(row => [row.version, row.price])).toEqual([[1, 5_400_00], [2, 6_000_00]]);
  const rows = await s.t.run(async ctx => (await ctx.db.query('commerceAdjustments').collect()).filter(row => row.targetType === 'package'));
  expect(rows.map(row => row.actor)).toEqual(['manager', 'manager', 'manager']);
  expect(rows.slice(1).map(row => [row.before, row.after])).toEqual([[{ price: 5_400_00 }, { price: 6_000_00 }], [{ onSale: true }, { onSale: false }]]);
});

it('refuses names, prices, days and contents a package can never have', async () => {
  const s = await packageDesk();
  const base = thai5(s), [session] = base.contents;
  const save = (patch: Partial<Parameters<typeof s.manager.mutation<typeof savePackage>>[1]>) => s.manager.mutation(savePackage, { ...base, ...patch } as never);
  for (const name of [' ', 'x'.repeat(PACKAGE_SALE.nameMax + 1), 'GV-7K4M-Q9XD']) await expect(save({ name })).rejects.toMatchObject(refusal('PACKAGE_NAME'));
  for (const price of [0, 99, 150_50, -100_00, 1e20]) await expect(save({ price })).rejects.toMatchObject(refusal('PACKAGE_PRICE'));
  for (const days of [0, 1.5, PACKAGE_SALE.maxDays + 1]) await expect(save({ days })).rejects.toMatchObject(refusal('PACKAGE_DAYS'));
  const gift = { kind: 'voucher' as const, faceValue: 500_00 };
  for (const contents of [
    [], [gift], [session, gift, gift], [{ ...session, units: 0 }], [{ ...session, units: 1.5 }], [{ ...session, serviceIds: [] }], [{ ...session, durationMins: [] }], [{ ...session, durationMins: [45] }],
    [{ ...session, referenceUnitPrice: 0 }], [session, { ...gift, faceValue: 50_00 }],
  ]) await expect(save({ contents })).rejects.toMatchObject(refusal('PACKAGE_CONTENT'));
  await expect(save({ price: 500_00, contents: [session, gift] })).rejects.toMatchObject(refusal('PACKAGE_PRICE'));
  await s.t.run(async ctx => { await ctx.db.patch(s.services.thai, { status: 'archived' }); await ctx.db.patch(s.robe.productId, { status: 'archived' }); });
  await expect(save({})).rejects.toMatchObject(refusal('PACKAGE_CONTENT'));
  await expect(save({ contents: [{ kind: 'product', units: 1, variantId: s.robe.small }] })).rejects.toMatchObject(refusal('PACKAGE_CONTENT'));
  expect(await versions(s)).toEqual([]);
});

it('asks what a session is worth when its price is a range', async () => {
  const s = await packageDesk();
  await s.t.run(ctx => ctx.db.patch(s.services.thai, { rangedPrice: { minimum: 1_000_00, maximum: 2_000_00, deposit: 500_00, conditions: 'By oil.' } }));
  await expect(s.manager.mutation(savePackage, thai5(s))).rejects.toMatchObject(refusal('PACKAGE_CONTENT'));
  await s.manager.mutation(savePackage, { ...thai5(s), contents: [{ ...thai5(s).contents[0], referenceUnitPrice: 1_500_00 }] });
  expect(await versions(s)).toHaveLength(1);
});

it('goes off sale whatever became of what is inside, and only that', async () => {
  const s = await packageDesk();
  const contents = [...thai5(s).contents, { kind: 'product' as const, units: 1, variantId: s.robe.small }];
  const { packageId } = await s.manager.mutation(savePackage, { ...thai5(s), contents });
  await s.t.run(async ctx => {
    await ctx.db.patch(s.services.thai, { status: 'archived' });
    await ctx.db.patch(s.robe.small, { status: 'archived' });
  });
  expect((await s.manager.query(packages, {})).packages[0].parts).toMatchObject([{ services: ['Thai massage'], gone: [s.services.thai] }, { label: 'Robe · Small', gone: true }]);
  const off = { ...thai5(s), contents, packageId, expectedRevision: 1, onSale: false };
  // Any other change is for later sales, so it is checked.
  await expect(s.manager.mutation(savePackage, { ...off, price: 6_000_00 })).rejects.toMatchObject(refusal('PACKAGE_CONTENT'));
  expect(await s.manager.mutation(savePackage, off)).toEqual({ packageId, revision: 2 });
  await expect(s.manager.mutation(savePackage, { ...off, expectedRevision: 2, onSale: true })).rejects.toMatchObject(refusal('PACKAGE_CONTENT'));
  expect((await versions(s)).map(row => row.version)).toEqual([1]);
  const rows = await s.t.run(async ctx => (await ctx.db.query('commerceAdjustments').collect()).filter(row => row.targetType === 'package'));
  expect(rows.slice(-1).map(row => [row.before, row.after])[0]).toEqual([{ onSale: true }, { onSale: false }]);
});

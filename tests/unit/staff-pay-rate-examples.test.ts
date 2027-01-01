// @vitest-environment edge-runtime
import { afterEach, describe, expect, it, vi } from 'vitest';
import { api } from '../../convex/_generated/api';
import type { Id } from '../../convex/_generated/dataModel';
import { sourceEntries } from '../../convex/services/private/pay/ledger';
import { commissionSetup, resetCommission } from '../../convex/testing/staffCommission.test-support';
import { PAY_DEFAULTS, type Group, type Rate } from '../../convex/shared/staffPay/programme';
import { examplePackage, exampleTreatment, packageEarns, sessionEarns, treatmentEarns } from '../../src/components/admin/staff-pay/rate-examples';
import { packageDesk } from '../support/package-desk-fixture';

/** The worked examples of Pay › Commission groups against the commission lines the app writes, to the satang. */
const pct = (bps: number): Rate => ({ kind: 'percent', bps }), fixed = (amount: number): Rate => ({ kind: 'fixed', amount });
const none: Rate = { kind: 'none' };
const group = (rates: Partial<Group['rates']>, overrides: Group['overrides'] = []): Group =>
  ({ id: 'therapist', name: 'Therapist', rates: { service: none, product: none, package: none, session: none, stayAddon: none, ...rates }, overrides });
afterEach(resetCommission);

describe('a treatment', () => {
  it.each([['a percent', pct(1_250)], ['a fixed amount', fixed(35_000)], ['more than is left', fixed(5_000_00)], ['nothing', none]] as const)(
    'earns what its paid line earns: %s', async (_, rate) => {
      const s = await commissionSetup();
      const programme = { ...s.programme, groups: s.programme.groups.map(row => row.id === 'junior' ? { ...row, rates: { ...row.rates, service: rate } } : row) };
      await s.owner.mutation(api.services.pay.programme.save, { expectedVersion: 1, expectedInForce: 1, expectedScheduled: [], programme, effectiveFrom: '2026-12-16', reason: 'Example' });
      vi.setSystemTime(Date.now() + 1000);
      const price = 1_799_99;
      await s.t.run(ctx => ctx.db.patch(s.serviceId, { price }));
      const { orderId, lineId, sourceKey } = await s.walkIn();
      await s.owner.mutation(api.pos.commands.updateLine.updateLine, { lineId, discount: { type: 'percent', value: 1_000 } });
      await s.pay(orderId);
      await s.drain();

      const example = treatmentEarns({ price, discountBps: 1_000, rate });
      expect((await s.rows(sourceKey)).map(({ base, amount }) => ({ base, amount }))).toEqual([{ base: example.counted, amount: example.earned }]);
      expect(example.price - example.discount - example.vat).toBe(example.counted);
    });
});

describe('a package', () => {
  it.each([['percents', pct(550), pct(1_000)], ['fixed amounts', fixed(20_000), fixed(10_000)], ['a small fixed package and nothing at each visit', fixed(1_000), none]] as const)(
    'earns what its sale and each of its visits earn: %s', async (_, packageRate, sessionRate) => {
      vi.stubEnv('STAFF_PAY_ENABLED', 'true');
      const s = await packageDesk();
      const earning = group({ package: packageRate, session: sessionRate });
      await s.owner.mutation(api.services.pay.programme.save, { expectedVersion: 0, expectedInForce: 0, expectedScheduled: [], programme: { ...PAY_DEFAULTS, groups: [earning, ...PAY_DEFAULTS.groups] }, reason: 'Example' });
      await s.owner.mutation(api.services.pay.plans.set, { staffId: s.therapist, expectedLatestRowId: null, change: { group: { groupId: 'therapist' } }, effectiveFrom: '2026-12-01', reason: 'Starting plan' });
      vi.setSystemTime(Date.now() + 1000);
      const mia = await s.guest('Mia');
      // ฿4,999 for three: a visit counts as the treatment's own price, never as a third of that.
      const { packageId } = await s.make({ name: 'Three Thai massages', price: 4_999_00, contents: [{ kind: 'session', units: 3, serviceIds: [s.services.oil, s.services.thai], durationMins: [60] }] });
      const { orderId, lineId } = await s.add(packageId, { customerId: mia });
      await s.owner.mutation(api.pos.commands.updateLine.updateLine, { lineId, sellerId: s.therapist });
      await s.pay(orderId);
      const grantId = (await s.t.run(ctx => ctx.db.get(lineId)))!.saleSnapshot!.contents[0]!.grantId!;
      const visits: Id<'appointments'>[] = [];
      for (let i = 0; i < 3; i++) visits.push((await s.useOne(grantId, mia, s.services.oil)).appointmentId);
      await s.t.finishAllScheduledFunctions(vi.runAllTimers);

      const draft = { programme: PAY_DEFAULTS, group: earning };
      const services = await s.owner.query(api.services.admin.listServices, {});
      const { packages } = await s.owner.query(api.commerce.packages.packages, {});
      const example = examplePackage(packages, services, draft)!;
      expect(example).toEqual({ name: 'Three Thai massages', price: 4_999_00, sessions: 3, treatmentPrice: 1_800_00, soldRate: packageRate, usedRate: sessionRate, own: true });
      const amounts = (key: string) => s.t.run(async ctx => (await sourceEntries(ctx, key)).map(row => row.amount));
      expect(await amounts(`line:${lineId}`)).toEqual([packageEarns(example.price, example.soldRate)]);
      for (const id of visits) expect(await amounts(`appointment:${id}`)).toEqual([sessionEarns(example.treatmentPrice, example.usedRate)]);
    });
});

describe('the example drawn', () => {
  const services = [
    { _id: 'ritual' as Id<'services'>, name: 'Ritual', category: 'Rituals', currency: 'THB', options: [{ durationMin: 90, price: 4_500_00 }] },
    { _id: 'range' as Id<'services'>, name: 'Consultation', category: 'Massage', currency: 'THB', options: [{ durationMin: 30, price: 500_00, rangedPrice: { min: 500_00, max: 900_00 } }] },
    { _id: 'thai' as Id<'services'>, name: 'Thai massage', category: 'Massage', currency: 'THB', options: [{ durationMin: 60, price: 1_800_00 }, { durationMin: 90, price: 2_500_00 }] },
  ] as unknown as Parameters<typeof exampleTreatment>[0];
  const ritualOnly = { saleType: 'service' as const, scope: 'item' as const, refId: 'ritual', label: 'Ritual', rate: fixed(35_000) };
  const pack = (packageId: string, serviceIds: string[], durationMins: number[] | null, more: object = {}) =>
    ({ packageId, name: packageId, price: 4_800_00, onSale: true, parts: [{ kind: 'session', units: 3, serviceIds, durationMins }], ...more });
  const packs = (...rows: object[]) => rows as unknown as Parameters<typeof examplePackage>[0];

  it('is a treatment the edited rate decides, else one at the rate that wins for it', () => {
    const edited = group({ service: pct(1_000) }, [ritualOnly]);
    expect(exampleTreatment(services, { programme: PAY_DEFAULTS, group: edited })).toEqual({ name: 'Thai massage · 60 min', price: 1_800_00, rate: pct(1_000), own: true });
    expect(exampleTreatment(services.slice(0, 1), { programme: PAY_DEFAULTS, group: edited })).toMatchObject({ name: 'Ritual · 90 min', rate: fixed(35_000), own: false });
    expect(exampleTreatment(services.slice(1, 2), { programme: PAY_DEFAULTS, group: edited })).toBeNull();
    expect(exampleTreatment([], { programme: PAY_DEFAULTS, group: edited })).toBeNull();
  });

  it('is a package on sale of sessions only, at the length it covers', () => {
    const draft = { programme: PAY_DEFAULTS, group: group({ package: pct(500), session: fixed(10_000) }) };
    const mixed = pack('mixed', ['thai'], [60], { parts: [{ kind: 'session', units: 3, serviceIds: ['thai'], durationMins: [60] }, { kind: 'voucher', contentKey: 'v', faceValue: 500_00 }] });
    const found = examplePackage(packs(pack('off', ['thai'], [60], { onSale: false }), mixed, pack('long', ['range', 'thai'], [90])), services, draft);
    expect(found).toMatchObject({ name: 'long', sessions: 3, treatmentPrice: 2_500_00, soldRate: pct(500), usedRate: fixed(10_000) });
    expect(examplePackage(packs(mixed, pack('range', ['range'], null)), services, draft)).toBeNull();
  });
});

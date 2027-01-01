import { api } from '../_generated/api';
import type { Doc, Id } from '../_generated/dataModel';
import type { PlanChange } from '../shared/staffPay/plans';
import type { PayProgramme } from '../shared/staffPay/programme';
import { resortDateTime } from '../shared/time';
import { commissionSetup } from './staffCommission.test-support';

export const months = api.services.pay.months;
/** Each case runs payments, the ledger and month closes through the harness; a cold start can pass 5 s on a busy machine. */
export const SLOW = 30_000;
export const GOOD = { serviceSales: 0, servicesDone: 0, addOnRate: 0, rebookRate: 0, lateCancels: 0, monthsAtShop: 1 };
export const at = (date: string, time = '10:00') => resortDateTime(date, time);

/** December 2026 for three people: Bee on a salary with one paid treatment, Mali on a day rate, Nok with a guaranteed minimum. */
export async function monthSetup() {
  const s = await commissionSetup();
  // Plans that start on the 1st: written directly, as the first row of an existing person may be.
  const plan = (staffId: Id<'staff'>, change: PlanChange, effectiveFrom = '2026-12-01') => s.t.run(ctx => ctx.db.insert('staffPayPlans', {
    staffId, effectiveFrom, recordedAt: Date.now() + 1, change, source: 'manual', reason: 'Opening terms',
    status: 'active', actor: 'owner@example.com',
  }));
  const person = (name: string, over: Partial<Doc<'staff'>> = {}) => s.t.run(ctx => ctx.db.insert('staff', {
    name, role: 'Therapist', color: '#336699', workingHours: [], breaks: [], status: 'active',
    createdAt: at('2026-06-01'), updatedAt: at('2026-06-01'), ...over,
  }));
  const snapshot = (staffId: Id<'staff'>, values: Partial<typeof GOOD>, over: { final?: boolean; partial?: boolean } = {}) =>
    s.t.run(ctx => ctx.db.insert('staffMonthMetrics', { staffId, month: '2026-12', values: { ...GOOD, ...values },
      final: over.final ?? true, partial: over.partial ?? false, computedAt: Date.now() }));
  await plan(s.a, { salary: { kind: 'monthly', amount: 1_500_000 } });
  await plan(s.b, { salary: { kind: 'daily', amount: 60_000 } });
  await plan(s.c, { floor: 1_200_000 });
  const saveProgramme = async (mutate: (p: PayProgramme) => PayProgramme, reason: string) => {
    const current = await s.owner.query(api.services.pay.programme.current, {});
    if (!current.enabled) throw new Error('Staff pay is off');
    await s.owner.mutation(api.services.pay.programme.save, { expectedVersion: current.version, expectedInForce: current.inForceVersion,
      expectedScheduled: current.scheduled.map(row => row.version), programme: mutate(current.programme), reason });
  };
  const sale = await s.walkIn();
  await s.pay(sale.orderId);
  await s.drain();
  const report = (month: string) => s.owner.query(months.report, { month }).then(r => {
    if (!r.enabled) throw new Error('Staff pay is off');
    return r;
  });
  const personIn = async (month: string, staffId: Id<'staff'>) => (await report(month)).people.find(p => p.staffId === staffId);
  const exportRows = (month: string) => s.owner.query(months.exportRows, { month }).then(r => {
    if (!r.enabled) throw new Error('Staff pay is off');
    return r;
  });
  const lines = () => s.t.run(ctx => ctx.db.query('payLines').take(100));
  const close = (expectedRevision = 0) => s.owner.mutation(months.close, { month: '2026-12', expectedRevision });
  const challenge = (over: Partial<PayProgramme['challenges'][number]> = {}) => saveProgramme(p => ({ ...p, challenges: [{ id: 'dec-one',
    month: '2026-12', title: 'Do a service', metric: 'servicesDone', target: 1, amount: 100_000, who: { kind: 'everyone' }, mode: 'each', ...over }] }),
  'December challenge');
  return { ...s, sale, plan, person, snapshot, saveProgramme, report, personIn, exportRows, lines, close, challenge };
}

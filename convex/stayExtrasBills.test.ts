// @vitest-environment node
/// <reference types="vite/client" />
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { api } from './_generated/api';
import type { Doc, Id } from './_generated/dataModel';
import { bookingLine } from './pos/private/orderModel';
import { NOON, TODAY, visitWorld } from './testing/customerVisit.test-support';
import { insertFixture } from './testing/completeFixture.test-support';

/** 220 generated bills of up to three stays: the extras are owed once, and the stay, Today, the Money tab and Take payment agree. */
const modules = import.meta.glob('./**/*.ts'), commands = api.pos.commands;
beforeEach(() => { vi.stubEnv('CUSTOMER_VISIT_ENABLED', 'true'); vi.useFakeTimers({ toFake: ['Date'], now: NOON }); });
afterEach(() => { vi.useRealTimers(); vi.unstubAllEnvs(); });

let seed = 7;
const rnd = () => { seed = (seed * 1103515245 + 12345) & 0x7fffffff; return seed / 0x7fffffff; };
const pick = <T,>(xs: readonly T[]) => xs[Math.floor(rnd() * xs.length)];

it('generated bills: extras once, readers agree', async () => {
  const s = await visitWorld(modules);
  const person = (name: string, more = {}) => s.t.run(ctx => ctx.db.insert('customers', { name, createdBy: 't', createdAt: 1, updatedAt: 1, ...more }));
  const A = s.customerId, B = await person('B'), C = await person('C'), firm = await person('Firm');
  const Aold = await person('A old', { mergedInto: A });
  const people = { A, B, C, firm, Aold };
  const problems = new Map<string, string[]>();
  const say = (kind: string, label: string) => problems.set(kind, [...problems.get(kind) ?? [], label]);
  const count = { bills: 0, onStay: 0, payer: 0, nobody: 0 };
  for (let round = 0; round < 220; round++) {
    const n = pick([1, 2, 2, 3, 3]);
    const owners = [pick([A, Aold]), B, pick([C, undefined, A])].slice(0, n);
    const gone = [0, 1, 2].slice(0, n).map(() => pick(['live', 'live', 'live', 'live', 'cancelled', 'failed'] as const));
    const own = pick(['none', 'none', 'opened', 'implicit'] as const), named = pick([null, null, 0, 1, 2]);
    const villas = [0, 1, 2].slice(0, n).filter(() => rnd() < 0.45);
    if (rnd() < 0.5) villas.reverse();
    const payer = pick([undefined, undefined, A, B, C, firm, Aold]);
    const cutlery = 100 + Math.floor(rnd() * 90000), qty = pick([1, 2, 3]);
    const { stays, orderId, line } = await s.t.run(async ctx => {
      const stays: Id<'bookings'>[] = [];
      for (let i = 0; i < n; i++) {
        const { _id, _creationTime, ...villa } = (await ctx.db.get(s.propertyId))!; void _id; void _creationTime;
        const propertyId = await ctx.db.insert('properties', { ...villa, slug: `v${round}-${i}`, name: `V${i}` });
        stays.push(await insertFixture(ctx, 'bookings', { propertyId, guestName: 'G', guestPhone: '1', checkIn: TODAY, checkOut: '2026-11-12', guests: 1, nights: 2, subtotal: 7001, discountAmount: 0, total: 7001, currency: 'THB', paymentStatus: gone[i] === 'failed' ? 'failed' : 'pending', status: gone[i] === 'cancelled' ? 'cancelled' : 'confirmed', confirmationCode: `R${round}${i}`, createdAt: 1, stayStatus: 'checked_in', ...(owners[i] ? { customerId: owners[i] } : {}) }));
      }
      const links: Partial<Doc<'orders'>> = { ...(own === 'none' ? {} : { bookingId: stays[0], ...(own === 'implicit' ? { implicitSourceLink: true } : {}) }), ...(named !== null && stays[named] ? { tripBookingId: stays[named] } : {}) };
      const orderId = await insertFixture(ctx, 'orders', { orderNumber: 1000 + round, status: 'draft', hasItems: true, itemCount: 1, total: 1, due: 1, currency: 'THB', revision: 1, createdBy: 't', createdAt: 1, updatedAt: 1, ...links, ...(payer ? { customerId: payer } : {}) });
      for (const i of villas) await ctx.db.insert('orderLines', { orderId, ...await bookingLine(ctx, (await ctx.db.get(stays[i]))!), createdAt: 1 });
      const line = await insertFixture(ctx, 'orderLines', { orderId, kind: 'extra', name: 'Flowers', qty, unitPrice: cutlery, currency: 'THB', createdAt: 1 });
      return { stays, orderId, line };
    });
    void line;
    const extras = cutlery * qty, who = (id?: Id<'customers'>) => Object.entries(people).find(([, value]) => value === id)?.[0] ?? 'nobody';
    const label = `#${round} own=${own} named=${named} villas=${villas} payer=${who(payer)} owners=${owners.map(who)} state=${gone}`;
    const views = await Promise.all(stays.map(bookingId => s.owner.query(api.bookings.admin.getForAdmin, { bookingId })));
    const onStays = views.reduce((sum, v) => sum + v!.extrasDue, 0);
    const linked = own !== 'none' || named !== null && Boolean(stays[named]) || villas.length > 0;
    count.bills++;
    if (onStays !== 0 && onStays !== extras) say('twice or part', `${label}: ${onStays} of ${extras}`);
    for (const v of views) if (v!.extras.reduce((sum, row) => sum + (row.paid ? 0 : row.amount ?? 0), 0) !== v!.extrasDue) say('list differs from due', label);
    // Today
    const today = await s.owner.query(api.bookings.admin.listForAdmin, { from: TODAY, to: '2026-11-11', bookingsOnly: true, includeRecordedStays: true });
    for (const [i, id] of stays.entries()) {
      const row = today.bookings.find(b => b._id === id);
      if (row && row.extrasDue !== views[i]!.extrasDue) say('Today differs', label);
      if (row && row.villaDue !== views[i]!.villaDue) say('Today villa differs', label);
    }
    // payer / nobody
    const toPay = async (customerId: Id<'customers'>) => (await s.owner.query(api.pos.customerMoney.unpaid, { customerId, today: TODAY }));
    const tabs = Object.fromEntries(await Promise.all((['A', 'B', 'C', 'firm'] as const).map(async key => [key, await toPay(people[key])] as const)));
    const holders = Object.entries(tabs).filter(([, tab]) => [...tab.bills, ...tab.otherBills].some(bill => bill._id === orderId)).map(([key]) => key);
    if (onStays) count.onStay++;
    else if (payer) { count.payer++; const key = who(payer) === 'Aold' ? 'A' : who(payer); if (!holders.includes(key)) say('payer tab lacks bill', `${label}`); }
    else { count.nobody++; if (linked && !holders.length && gone.includes('live') ) say('nowhere', label); }
    // Take payment on the stay that owes the extras opens the bill, amount matches
    const at = views.findIndex(v => v!.extrasDue > 0);
    if (at >= 0) {
      const visit = await s.owner.query(api.bookings.admin.getForAdmin, { bookingId: stays[at] });
      const take = visit!.villaDue + visit!.extrasDue - visit!.extrasApart;
      if (take > 0) {
        try {
          const opened = await s.owner.mutation(commands.openStayCheckout.openStayCheckout, { bookingId: stays[at] });
          const due = (await s.owner.query(api.pos.orders.getOrder, { orderId: opened.orderId }))!.totals.due;
          const others = villas.filter(i => i !== at).length * 7001;
          if (opened.orderId === orderId ? due !== take + others : due !== take) say('Take payment differs', `${label}: asks ${due}, said ${take}, others ${others}, same bill ${opened.orderId === orderId}`);
        } catch (e) { say('Take payment throws', `${label}: ${String(e).slice(0, 120)}`); }
      }
    }
    await s.t.run(async ctx => {
      for (const l of await ctx.db.query('orderLines').collect()) await ctx.db.delete(l._id);
      for (const o of await ctx.db.query('orders').collect()) await ctx.db.delete(o._id);
      for (const id of stays) await ctx.db.delete(id);
      for (const p of await ctx.db.query('properties').collect()) if (p._id !== s.propertyId) await ctx.db.delete(p._id);
    });
  }
  expect([...problems]).toEqual([]);
  expect(count.onStay).toBeGreaterThan(50);
}, 120_000);

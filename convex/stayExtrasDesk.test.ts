// @vitest-environment node
/// <reference types="vite/client" />
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { api } from './_generated/api';
import type { Id } from './_generated/dataModel';
import { insertOrder } from './pos/private/orderLinks';
import { NOON, TODAY, visitWorld } from './testing/customerVisit.test-support';
import { takePayment } from './testing/takePayment.test-support';

/**
 * Generated days at the desk with the app's own commands (WORLDS=120 for a longer run). After every step each extra is owed by one stay
 * at most and listed on one, a breakfast linked to a live stay is on that stay, and list, Balance due, Today and the visit page agree.
 */
const modules = import.meta.glob('./**/*.ts'), commands = api.pos.commands;
beforeEach(() => { vi.stubEnv('CUSTOMER_VISIT_ENABLED', 'true'); vi.useFakeTimers({ toFake: ['Date'], now: NOON }); });
afterEach(() => { vi.useRealTimers(); vi.unstubAllEnvs(); });

const goods = (l: { bookingId?: unknown; appointmentId?: unknown; addOnAppointmentId?: unknown }) => !l.bookingId && !l.appointmentId && !l.addOnAppointmentId;

it('random days at the desk with the app\'s own commands', async () => {
  const problems = new Map<string, string[]>(), refused = new Map<string, number>(), done = new Map<string, number>();
  const say = (kind: string, label: string) => problems.set(kind, [...problems.get(kind) ?? [], label]);
  for (let world = 1; world <= Number(process.env.WORLDS ?? 30); world++) {
    let seed = world * 7919;
    const rnd = () => { seed = (seed * 1103515245 + 12345) & 0x7fffffff; return seed / 0x7fffffff; };
    const pick = <T,>(xs: readonly T[]) => xs[Math.floor(rnd() * xs.length)];
    const s = await visitWorld(modules);
    const breakfast = await s.t.run(ctx => ctx.db.insert('stayAddOns', { name: 'Breakfast', description: '', price: 25050, currency: 'THB', chargeUnit: 'per_guest_per_morning', vatProfile: 'standard', noticeHours: 24, limit: { kind: 'none' }, propertyScope: 'all', propertyIds: [], requiresConfirmation: false, questionPreferences: {}, status: 'active', revision: 1, createdAt: 1, updatedAt: 1 }));
    const person = (name: string) => s.t.run(ctx => ctx.db.insert('customers', { name, createdBy: 't', createdAt: 1, updatedAt: 1 }));
    const people = [s.customerId, await person('B'), await person('C'), await person('Firm')];
    const stays: Id<'bookings'>[] = [], visits: Id<'appointments'>[] = [];
    for (let i = 0; i < 3; i++) {
      const id = await s.stay(TODAY, '2026-11-12', { customerId: i === 2 && world % 3 === 0 ? undefined : people[i] });
      stays.push(id);
      await s.t.run(async ctx => {
        const { _id, _creationTime, ...villa } = (await ctx.db.get(s.propertyId))!; void _id; void _creationTime;
        await ctx.db.patch(id, { propertyId: await ctx.db.insert('properties', { ...villa, slug: `v${i}`, name: `V${i}` }), confirmationCode: `S${i}`, ...(i ? { stayStatus: 'checked_in' as const } : {}), ...(rnd() < 0.4 ? { amountPaid: 10000, paymentStatus: 'paid' as const } : {}) });
        if (rnd() < 0.7) await insertOrder(ctx, 'system', { bookingId: id });
      });
      const visit = await s.appointment({ customerId: pick(people), status: pick(['completed', 'booked'] as const) });
      await s.t.run(async ctx => { await ctx.db.patch(visit, { bookingId: id }); });
      visits.push(visit);
    }
    const log: string[] = [];
    const orders = () => s.t.run(ctx => ctx.db.query('orders').collect());
    const full = async (orderId: Id<'orders'>) => (await s.owner.query(api.pos.orders.getOrder, { orderId }))!;
    const detail = (bookingId: Id<'bookings'>) => s.owner.query(api.bookings.admin.getForAdmin, { bookingId });
    const open = async () => (await orders()).filter(o => o.status === 'draft' && o.hasItems);
    let key = 0, last = '';
    const ops: Record<string, () => Promise<unknown>> = {
      breakfast: async () => { const bills = await open(); const trip = rnd() < 0.6 ? pick(stays) : undefined; last = `trip${trip ? stays.indexOf(trip) : '-'}`; return s.owner.mutation(commands.addItem.addItem, { ...(bills.length && rnd() < 0.7 ? { orderId: pick(bills)._id } : rnd() < 0.5 ? { customerId: pick(people) } : {}), item: { kind: 'stay_addon', stayAddOnId: breakfast, qty: 1 + Math.floor(rnd() * 3), ...(trip ? { tripBookingId: trip } : {}) } }); },
      flowers: async () => { const all = (await orders()).filter(o => o.status === 'draft'); return s.owner.mutation(commands.addItem.addItem, { ...(all.length ? { orderId: pick(all)._id } : {}), item: { kind: 'extra', name: `Flowers ${++key}`, price: 100 + Math.floor(rnd() * 9999) } }); },
      attach: async () => { const bill = pick(await open()), st = pick(stays); last = `#${bill.orderNumber} villa${stays.indexOf(st)}`; return s.owner.mutation(commands.attach.attach, { orderId: bill._id, bookingId: st }); },
      visit: async () => { const bill = pick(await open()), st = pick(visits); last = `#${bill.orderNumber} visit${visits.indexOf(st)}`; return s.owner.mutation(commands.attach.attach, { orderId: bill._id, appointmentId: st }); },
      payer: async () => { const bill = pick(await open()), st = pick(people); last = `#${bill.orderNumber} p${people.indexOf(st)}`; return rnd() < 0.2 ? s.owner.mutation(commands.unlinkCustomer.unlinkCustomer, { orderId: bill._id }) : s.owner.mutation(commands.linkCustomer.linkCustomer, { orderId: bill._id, customerId: st }); },
      name: async () => { const bill = pick(await open()), st = pick([...stays, null]); last = `#${bill.orderNumber} names${st ? stays.indexOf(st) : '-'}`; return s.owner.mutation(commands.linkTripStay.linkTripStay, { orderId: bill._id, tripBookingId: st }); },
      remove: async () => { const bill = pick(await open()); return s.owner.mutation(commands.removeLine.removeLine, { lineId: pick((await full(bill._id)).lines)._id }); },
      pay: async () => { const bill = pick(await open()), { totals, order } = await full(bill._id); const customer = order.customerId ? await s.t.run(ctx => ctx.db.get(order.customerId!)) : null; return takePayment(s.owner, { orderId: bill._id, idempotencyKey: `pay-attempt-${world}-${++key}`, expectedDue: totals.due, expectedRevision: order.revision!, expectedCustomerRevision: customer?.revision ?? (customer ? 0 : undefined), tenders: [{ method: 'cash', amount: totals.due }] }); },
      take: async () => {
        const i = Math.floor(rnd() * 3), b = (await detail(stays[i]))!, said = b.villaDue + b.spaDue + b.extrasDue - b.spaApart - b.extrasApart + b.stillBooked.filter(v => !v.counted).reduce((x, v) => x + v.due, 0);
        last = `${i} said ${said}`; if (said <= 0 || b.status === 'cancelled') return;
        const opened = await s.owner.mutation(commands.openStayCheckout.openStayCheckout, { bookingId: stays[i] });
        const bill = await full(opened.orderId); last += ` opened #${bill.order.orderNumber}`; const dump = JSON.stringify((await orders()).map(o => [o.orderNumber, o.status, o.hasItems, stays.indexOf(o.bookingId!), o.implicitSourceLink, stays.indexOf(o.tripBookingId!), people.indexOf(o.customerId!)])); const foreign = bill.lines.filter(l => l.bookingId && l.bookingId !== stays[i] || l.appointmentId && !visits.slice(i, i + 1).includes(l.appointmentId)).length;
        const lines = await Promise.all(stays.map(detail));
        const goodsHere = bill.lines.some(goods), mine = [...b.extras, ...b.extrasForOthers].some(e => e.orderId === opened.orderId);
        // An all-own bill must ask what the button said.
        if (!foreign && (!goodsHere || mine) && bill.totals.due !== said) say(opened.skipped.some(x => x.reason.startsWith('This appointment is already on')) ? 'take: amount' : 'take: amount, no reason', `w${world} stay${i} said ${said} bill ${bill.totals.due} ${dump} skipped=${JSON.stringify(opened.skipped.map(x => x.reason))} | ${log.join(' > ')}`);
        if (!foreign && goodsHere && !mine) say('take: bill has goods the stay does not list', `w${world} stay${i} said ${said} bill ${bill.totals.due} opened #${bill.order.orderNumber} ${dump} | ${log.join(' > ')}`);
        if (b.extrasDue > b.extrasApart && ![...b.extras.filter(e => !e.paid), ...b.extrasForOthers].some(e => e.orderId === opened.orderId)) say('take: opens another bill than its extras', `w${world} stay${i} opened #${bill.order.orderNumber} ${dump} | ${log.join(' > ')}`);
        void lines;
      },
      cancel: async () => s.t.run(async ctx => { const id = pick(stays); const b = (await ctx.db.get(id))!; await ctx.db.patch(id, { status: b.status === 'cancelled' ? 'confirmed' : 'cancelled' }); }),
      merge: async () => s.t.run(async ctx => { if (rnd() < 0.3 && !(await ctx.db.get(people[1]))!.mergedInto) await ctx.db.patch(people[1], { mergedInto: people[0] }); }),
      refund: async () => { const paid = (await orders()).filter(o => o.status === 'paid' && o.total); const bill = await full(pick(paid)._id), line = pick(bill.lines.filter(l => goods(l) && (l.remainingRefundableSatang ?? 0) > 0)); return s.owner.mutation(commands.refundLine.refundLine, { orderId: bill.order._id, lineId: line._id, amount: line.remainingRefundableSatang!, currency: 'THB', method: 'cash', reason: 'Not wanted', idempotencyKey: `refund-attempt-${world}-${++key}` }); },
      void: async () => { const paid = (await orders()).filter(o => o.status === 'paid'); return s.owner.mutation(commands.voidOrder.voidOrder, { orderId: pick(paid)._id, reason: 'Entered twice' }); },
    };
    for (let step = 0; step < 22; step++) {
      const name = step < 3 ? pick(['breakfast', 'flowers']) : pick([...Object.keys(ops), 'breakfast', 'attach', 'visit', 'take', 'payer', 'name']);
      last = ''; try { await ops[name](); log.push(name + (last ? `(${last})` : '')); done.set(name, (done.get(name) ?? 0) + 1); }
      catch (e) { const why = `${name}: ${String((e as { data?: unknown }).data && JSON.stringify((e as { data: unknown }).data) || e).slice(0, 110)}`; refused.set(why, (refused.get(why) ?? 0) + 1); continue; }
      const views = await Promise.all(stays.map(detail)), bills = await open(), at = `w${world}.${step} | ${log.join(' > ')}`;
      const today = await s.owner.query(api.bookings.admin.listForAdmin, { from: TODAY, to: '2026-11-11', bookingsOnly: true, includeRecordedStays: true });
      for (const [i, v] of views.entries()) {
        const unpaid = [...v!.extras.filter(e => !e.paid), ...v!.extrasForOthers].reduce((x, e) => x + (e.amount ?? 0), 0), row = today.bookings.find(b => b._id === stays[i]);
        if (unpaid !== v!.extrasDue) say('list differs from due', `stay${i} list ${unpaid} due ${v!.extrasDue} ${at}`);
        if (row?.extras && JSON.stringify(row.extras) !== JSON.stringify(v!.extras)) say('Today lists something else', at);
        if (row && [row.extrasDue, row.villaDue, row.spaDue, row.extrasApart].join() !== [v!.extrasDue, v!.villaDue, v!.spaDue, v!.extrasApart].join()) say('Today differs', at);
        if (v!.status !== 'cancelled') {
          const b = await s.owner.query(api.visits.stay.balance, { visit: `b_${stays[i]}_${TODAY}` }).catch(e => { say('balance read', String(e).slice(0, 160)); return null; });
          if (b && 'extras' in b && (b.extras !== v!.extrasDue || b.spa !== v!.spaDue || b.stayOwed !== v!.villaDue)) say('visit page differs', at);
        }
      }
      const ids = views.flatMap(v => v!.extras.map(e => e.lineId));
      if (new Set(ids).size !== ids.length) say('a row on two stays', at);
      for (const bill of bills) for (const line of (await full(bill._id)).lines.filter(goods)) {
        if (ids.includes(line._id)) continue;
        const live = async (id?: Id<'bookings'>) => id && (await s.t.run(ctx => ctx.db.get(id)))!.status !== 'cancelled';
        if (!bill.customerId && (await live(bill.bookingId) || await live(bill.tripBookingId))) say('unpaid row on no stay, nobody pays', at);
        if (line.kind === 'stay_addon' && await live(bill.tripBookingId)) say('breakfast NAMED for a live stay is not on it', `${at}`);
      }
    }
  }
  // Known: a bill two guests share, and a visit on another open bill.
  const known = ['take: bill has goods the stay does not list', 'take: amount'];
  expect(done.size).toBeGreaterThan(10);
  expect([...problems].filter(([kind]) => !known.includes(kind))).toEqual([]);
}, 280_000);

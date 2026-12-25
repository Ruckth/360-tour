// @vitest-environment edge-runtime
/// <reference types="vite/client" />
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { api } from './_generated/api';
import { NOON, TODAY } from './testing/customerVisit.test-support';
import { erasureWorld } from './testing/erasure.test-support';

/** Somebody who still owes for their own row of another guest's bill can't be erased yet. Amounts in satang. */
const modules = import.meta.glob('./**/*.ts');
beforeEach(() => {
  vi.useFakeTimers({ now: NOON });
  for (const name of ['CUSTOMER_VISIT_ENABLED', 'CUSTOMER_ERASE_ENABLED']) vi.stubEnv(name, 'true');
});
afterEach(() => { vi.useRealTimers(); vi.unstubAllEnvs(); });

const open = api.pos.commands.openOrderForLink.openOrderForLink;
/** Another guest's stay, and this person's completed massage during it, on the stay's bill that nobody pays yet. */
async function shared() {
  const w = await erasureWorld(modules);
  const other = await w.customer({ name: 'Other Example' });
  const bookingId = await w.stay('2026-11-08', '2026-11-12', { customerId: other });
  const appointmentId = await w.appointment({ status: 'completed', customerId: w.customerId });
  await w.t.run(ctx => ctx.db.patch(appointmentId, { bookingId }));
  const { orderId } = await w.owner.mutation(open, { bookingId });
  const addMassage = () => w.owner.mutation(open, { appointmentId, customerId: w.customerId });
  const blockers = async () => (await w.owner.query(api.visits.erasure.preview, { customerId: w.customerId })).blockers;
  return { ...w, other, bookingId, appointmentId, orderId, addMassage, blockers };
}

describe('erasing someone with a row on another guest’s bill', () => {
  it('stops with the bill, what to do and a link while Money says they owe', async () => {
    const w = await shared();
    await w.addMassage();
    expect((await w.owner.query(api.pos.customerMoney.unpaid, { customerId: w.customerId, today: TODAY })).otherBills).toMatchObject([{ _id: w.orderId, due: 1000, shared: true }]);
    const [found, ...more] = await w.blockers();
    expect(more).toEqual([]);
    expect(found).toMatchObject({ todo: 'Take payment for their items, or remove them from the bill.', href: `/admin/checkout?order=${w.orderId}` });
    expect(found.label).toMatch(/^Their items on /);
    await w.look();
    await expect(w.start()).rejects.toThrow(/Finish these first: Their items on /);
    expect((await w.get(w.customerId))?.erasedAt).toBeUndefined();
  });

  it('looks again when erasing starts', async () => {
    const w = await shared();
    await w.look();
    await w.addMassage();
    await expect(w.start()).rejects.toThrow(/Finish these first: Their items on /);
    expect((await w.get(w.customerId))?.erasedAt).toBeUndefined();
  });

  it('does not stop for another guest’s bill with nothing of theirs to pay', async () => {
    const w = await shared();
    expect(await w.blockers()).toEqual([]);
  });
});

/** More newer open bills than are read at once, so the old one is only reached through the guest's own records. */
async function newerBills(w: Awaited<ReturnType<typeof shared>>, count = 300) {
  await w.t.run(async ctx => {
    const bill = (await ctx.db.get(w.orderId))!;
    for (let at = 1; at <= count; at++) await ctx.db.insert('orders', { ...bill, _id: undefined, _creationTime: undefined, bookingId: undefined, orderNumber: 1000 + at, updatedAt: bill.updatedAt + at } as never);
  });
}
const newerVisits = (w: Awaited<ReturnType<typeof shared>>, count: number) => w.t.run(async ctx => {
  const visit = (await ctx.db.get(w.appointmentId))!;
  for (let at = 1; at <= count; at++) await ctx.db.insert('appointments', { ...visit, _id: undefined, _creationTime: undefined, bookingId: undefined, status: 'cancelled', start: visit.start + at * 60_000, end: visit.end + at * 60_000, confirmationCode: `SVC-X-${at}` } as never);
});

describe('a charge on another guest’s old bill, past what is read at once', () => {
  it('is found when it is a fee', async () => {
    const w = await shared();
    await w.t.run(ctx => ctx.db.patch(w.appointmentId, { status: 'no_show', bookingId: undefined }));
    await w.owner.mutation(api.pos.commands.addAppointmentFee.addAppointmentFee, { orderId: w.orderId, appointmentId: w.appointmentId, kind: 'no_show', amount: 700 });
    expect(await w.blockers()).toMatchObject([{ href: `/admin/checkout?order=${w.orderId}` }]);
    await newerBills(w);
    expect(await w.blockers()).toMatchObject([{ href: `/admin/checkout?order=${w.orderId}` }]);
    await w.look();
    await expect(w.start()).rejects.toThrow(/Finish these first: Their items on /);
  });

  it('is found behind more than a hundred newer appointments', async () => {
    const w = await shared();
    await w.addMassage();
    await newerBills(w);
    await newerVisits(w, 100);
    expect(await w.blockers()).toMatchObject([{ href: `/admin/checkout?order=${w.orderId}` }]);
    await w.look();
    await expect(w.start()).rejects.toThrow(/Finish these first: Their items on /);
    expect((await w.get(w.customerId))?.erasedAt).toBeUndefined();
  });

  it('stops erasing with a clear sentence when there are more appointments than can be gone through', async () => {
    const w = await shared();
    await newerVisits(w, 500);
    expect(await w.blockers()).toMatchObject([{ label: 'Too many records' }]);
    await w.look();
    await expect(w.start()).rejects.toThrow(/more records than can be erased in one go/);
    expect((await w.get(w.customerId))?.erasedAt).toBeUndefined();
  });
});

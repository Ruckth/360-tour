// @vitest-environment edge-runtime
/// <reference types="vite/client" />
import { afterEach, describe, expect, it, vi } from 'vitest';
import { packageDesk } from '../../tests/support/package-desk-fixture';
import { refusal } from '../../tests/support/voucher-desk-fixture';
import { api } from '../_generated/api';
import type { Id } from '../_generated/dataModel';
import { visitLines } from '../marketing/private/profitRows';
import { visitCost, visitReceived } from '../shared/serviceAddOns';
import { appointmentTarget } from '../shared/staffPay/commission';

/** A visit's add-ons on receipts paid by attempt: a session pays for the massage only, and each row goes back through Return items. */
afterEach(() => { vi.useRealTimers(); });
const STONES = 300_25;

async function desk() {
  const s = await packageDesk(), guest = await s.guest('Example Guest');
  const visit = async () => {
    const id = await s.visit(guest);
    await s.t.run(async ctx => {
      const addOnId = await ctx.db.insert('serviceAddOns', { name: 'Hot stones', price: STONES, currency: 'THB', durationMin: 15, categories: ['Spa'], serviceIds: [], status: 'active', createdAt: 1, updatedAt: 1 });
      await ctx.db.patch(id, { addOns: [{ addOnId, name: 'Hot stones', minutes: 15, price: STONES }] });
    });
    return id;
  };
  const stones = async (orderId: Id<'orders'>) => (await s.view(orderId)).lines.find(line => line.name === 'Hot stones')!._id;
  const profit = (id: Id<'appointments'>) => s.t.run(async ctx => { await ctx.db.patch(id, { status: 'completed' }); return (await visitLines(ctx, id)).reduce((sum, { line }) => sum + (line?.revenue ?? 0), 0); });
  return { ...s, guest, visit, stones, profit };
}

describe('a visit paid with a package session', () => {
  const covered = async () => {
    const s = await desk(), { grantId } = await s.sellPackage(s.guest);
    const plain = await s.useOne(grantId, s.guest), row = await s.visitBill(await s.visit());
    await s.use(row.lineId, grantId);
    expect((await s.view(row.orderId)).totals.due).toBe(STONES);
    await s.pay(row.orderId);
    return { ...s, ...row, grantId, plain, useId: (await s.visitRow(row.appointmentId)).coverage!.useId };
  };

  it('charges its add-ons beside the session, and counts them for the therapist and in profit', async () => {
    const s = await covered(), visit = await s.visitRow(s.appointmentId), use = await s.t.run(ctx => ctx.db.get(s.useId));
    expect(visit).toMatchObject({ paymentStatus: 'paid', amountPaid: 0, addOnsBilled: STONES });
    expect([visitCost(visit), visitReceived(visit).net]).toEqual([visit.price + STONES, STONES]);
    const net = STONES - visit.addOnsVat!, bare = { ...visit, addOnsBilled: undefined, addOnsVat: undefined };
    expect(appointmentTarget(visit, use)!.base - appointmentTarget(bare, use)!.base).toBe(net);
    expect(await s.profit(s.appointmentId) - await s.profit(s.plain.appointmentId)).toBeGreaterThanOrEqual(net - 1);
  });

  it('gives the session back only with the add-ons: together they are owed again', async () => {
    const s = await covered(), back = { kind: 'restoreSession' as const, lineId: s.lineId, useId: s.useId };
    await expect(s.giveBack(s.orderId, [back])).rejects.toMatchObject(refusal('RETURN_ADD_ON'));
    expect(await s.giveBack(s.orderId, [back, { kind: 'line', lineId: await s.stones(s.orderId), units: 1 }])).toBe(STONES);
    const visit = await s.visitRow(s.appointmentId);
    expect(visit).toMatchObject({ paymentStatus: 'unpaid', price: 1_200_00 });
    expect([visit.addOnsBilled, visitCost(visit), visitReceived(visit).net]).toEqual([undefined, 1_200_00 + STONES, 0]);
  });
});

describe('a visit paid by attempt', () => {
  const paid = async () => { const s = await desk(), { packageId } = await s.make(), { orderId } = await s.add(packageId, { customerId: s.guest }), row = await s.visitBill(await s.visit(), orderId); await s.pay(row.orderId); return { ...s, ...row }; };

  it('gives the add-on back alone', async () => {
    const s = await paid(), lineId = await s.stones(s.orderId);
    expect(await s.giveBack(s.orderId, [{ kind: 'line', lineId, units: 1 }])).toBe(STONES);
    const visit = await s.visitRow(s.appointmentId);
    expect(visit).toMatchObject({ paymentStatus: 'paid', amountRefunded: 0, addOnsBilled: STONES, addOnsRefunded: STONES });
    expect(visitReceived(visit).net).toBe(1_200_00);
    // The massage can still go back after it.
    expect(await s.giveBack(s.orderId, [{ kind: 'line', lineId: s.lineId, units: 1 }])).toBe(1_200_00);
    expect(visitReceived(await s.visitRow(s.appointmentId)).net).toBe(0);
    expect(await s.profit(s.appointmentId)).toBe(0);
  });

  it('is charged, paid and given back at another branch, by staff who work only there', async () => {
    const s = await desk(), { packageId } = await s.make(), id = await s.visit(), branchId = s.branches.town;
    await s.t.run(ctx => ctx.db.insert('staffGrants', { branchIds: [branchId], role: 'manager', email: 'town@example.com', tokenIdentifier: 'town', createdAt: 1, updatedAt: 1, updatedByEmail: 'owner@example.com' }));
    const town = s.t.withIdentity({ email: 'town@example.com', tokenIdentifier: 'town', emailVerified: true });
    const { orderId } = await s.add(packageId, { customerId: s.guest, branchId }, town);
    await s.visitBill(id, orderId, town);
    expect(await s.t.run(ctx => ctx.db.get(orderId))).toMatchObject({ stockBranchId: branchId, due: 5_400_00 + 1_200_00 + STONES });
    await s.pay(orderId, undefined, town);
    expect(visitReceived(await s.visitRow(id)).net).toBe(1_200_00 + STONES);
    // The bill is the other branch's: somebody of the main branch alone neither reads it nor gives its add-on back.
    const back = [{ kind: 'line' as const, lineId: await s.stones(orderId), units: 1 }];
    expect(await s.manager.query(api.pos.orders.getOrder, { orderId })).toBeNull();
    await expect(s.giveBack(orderId, back, undefined, s.manager)).rejects.toThrow();
    expect(await s.giveBack(orderId, back, undefined, town)).toBe(STONES);
    expect(await s.visitRow(id)).toMatchObject({ paymentStatus: 'paid', amountRefunded: 0, addOnsRefunded: STONES });
  });

  it('gives the massage back with its add-on, and says so on one paper', async () => {
    const s = await paid();
    expect(await s.giveBack(s.orderId, [{ kind: 'line', lineId: s.lineId, units: 1 }, { kind: 'line', lineId: await s.stones(s.orderId), units: 1 }])).toBe(1_200_00 + STONES);
    const visit = await s.visitRow(s.appointmentId);
    expect([visit.paymentStatus, visitReceived(visit).net]).toEqual(['refunded', 0]);
    const papers = await s.t.run(async ctx => (await ctx.db.query('receiptSnapshots').collect()).filter(paper => paper.kind === 'refund'));
    expect(papers.map(paper => [paper.lines.length, paper.totals.total])).toEqual([[2, 1_200_00 + STONES]]);
  });
});

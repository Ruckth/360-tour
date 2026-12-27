import { vi } from 'vitest';
import { api } from '../_generated/api';
import type { Id } from '../_generated/dataModel';
import type { MutationCtx } from '../_generated/server';
import { NOON, visitWorld } from './customerVisit.test-support';
import { takePayment } from './takePayment.test-support';

/** An invented tax ID with a right last digit. */
export const TAX_ID = '0105561000003';
export const PERSON = { person: { name: 'Mali Example', address: '2 Hill Road' } };
export const COMPANY = { name: 'Fern Trading Co., Ltd.', taxId: '0-1055-62000-01-5', branchCode: '00000', address: '1 Sample Road, Bangkok 10500', email: 'accounts@example.com' };
const papers = api.pos.taxDocuments;

export function papersOn() {
  vi.useFakeTimers({ toFake: ['Date'], now: NOON });
  for (const name of ['CUSTOMER_VISIT_ENABLED', 'TAX_DOCUMENTS_ENABLED', 'GUEST_RECEIPT_LINKS_ENABLED']) vi.stubEnv(name, 'true');
}

/** Another branch with the same company details. */
export async function secondBranch(ctx: MutationCtx, branchId: Id<'branches'>, change: object = {}) {
  const { issuer, state } = (await ctx.db.get(branchId))!;
  return ctx.db.insert('branches', { key: 'second', slug: 'second', name: 'Second', issuer: { ...issuer, ...change }, state, stateChangedAt: 1, stateChangedByEmail: 'x@example.com', revision: 1, createdAt: 1, updatedAt: 1 });
}

/** The visit world with a real company, and short ways to sell, pay back and make papers. */
export async function papersWorld(modules: Record<string, () => Promise<unknown>>, { taxId = TAX_ID as string | null } = {}) {
  const world = await visitWorld(modules), { t, owner, customerId, branchId } = world;
  let n = 0;
  const key = () => `paper-key-${++n}`;
  const issuer = (change: object) => t.run(async ctx => { const branch = (await ctx.db.get(branchId))!; await ctx.db.patch(branchId, { issuer: { ...branch.issuer, legalName: 'Bay Resort Co., Ltd.', address: '9 Bay Road', ...change } }); });
  if (taxId) await issuer({ taxId });
  /** Work that runs right after a commit (automatic credit notes). */
  const later = async () => { for (let round = 0; round < 3; round++) { await new Promise(resolve => { setTimeout(resolve, 0); }); await t.finishInProgressScheduledFunctions(); } };
  const bill = async (items: Array<[string, number, 'exempt'?]>, who: Id<'customers'> | null = customerId) => {
    let orderId: Id<'orders'> | undefined;
    for (const [name, price, exempt] of items) {
      ({ orderId } = await owner.mutation(api.pos.commands.addItem.addItem, { ...(orderId ? { orderId } : {}), item: { kind: 'extra', name, price } }) as { orderId: Id<'orders'> });
      if (exempt) await t.run(async ctx => { const row = (await ctx.db.query('orderLines').withIndex('by_orderId', q => q.eq('orderId', orderId!)).order('desc').first())!; await ctx.db.patch(row._id, { vatProfile: 'exempt' }); });
    }
    if (who) await owner.mutation(api.pos.commands.linkCustomer.linkCustomer, { orderId: orderId!, customerId: who });
    return orderId!;
  };
  const order = (orderId: Id<'orders'>) => t.run(async ctx => (await ctx.db.get(orderId))!);
  const pay = async (orderId: Id<'orders'>, more: { received?: number; idempotencyKey?: string } = {}) => {
    const row = await order(orderId), payer = row.customerId ? await t.run(ctx => ctx.db.get(row.customerId!)) : null;
    await takePayment(owner, { orderId, idempotencyKey: more.idempotencyKey ?? key(), expectedDue: row.due, expectedRevision: row.revision!, notifyGuest: false, ...(payer ? { expectedCustomerRevision: payer.revision ?? 0 } : {}), tenders: [{ method: 'cash', amount: row.due, ...(more.received ? { received: more.received } : {}) }] });
    return t.run(async ctx => (await ctx.db.query('receiptSnapshots').withIndex('by_orderId', q => q.eq('orderId', orderId)).first())!._id);
  };
  const refund = async (orderId: Id<'orders'>, amount: number, line = 0) => {
    const { lines } = (await owner.query(api.pos.orders.getOrder, { orderId }))!;
    await owner.mutation(api.pos.commands.refundLine.refundLine, { orderId, lineId: lines[line]._id, amount, currency: 'THB', method: 'cash', reason: 'Not as described', idempotencyKey: `refund-${key()}` });
    await later();
  };
  /** Corrects who paid (null: nobody by name). */
  const payer = async (orderId: Id<'orders'>, who: Id<'customers'> | null) => owner.mutation(api.pos.commands.amendOrderPayment.amendOrderPayment, {
    orderId, expectedCorrectionRevision: (await order(orderId)).correctionRevision ?? 0, idempotencyKey: `amend-${key()}`, reason: 'Someone else paid', customer: { customerId: who, expectedCustomerRevision: who ? 0 : undefined },
  });
  const taxInvoice = (snapshotId: Id<'receiptSnapshots'>, more: { operationKey?: string; buyer?: typeof PERSON | { companyId: Id<'customerCompanies'> }; customerId?: Id<'customers'> } = {}, client = owner) =>
    client.mutation(papers.issue, { customerId: more.customerId ?? customerId, paper: { kind: 'taxInvoice', snapshotId }, buyer: more.buyer ?? PERSON, language: 'both', operationKey: more.operationKey ?? key() });
  const invoice = async (orderId: Id<'orders'>, more: { dueDate?: string; expectedRevision?: number } = {}) => owner.mutation(papers.issue, {
    customerId, paper: { kind: 'invoice', source: { orderId }, expectedRevision: (await order(orderId)).revision!, dueDate: '2026-11-17', ...more }, buyer: PERSON, language: 'both', operationKey: key(),
  });
  const list = async (client = owner, more: object = {}) => (await client.query(papers.list, { customerId, limit: 30, ...more })).papers;
  const get = async (paper: { documentId: Id<'taxDocuments'> } | { snapshotId: Id<'receiptSnapshots'> }, client = owner) => (await client.query(papers.get, { paper: 'documentId' in paper ? { documentId: paper.documentId } : { snapshotId: paper.snapshotId } })).paper;
  const other = (name = 'Bea Example') => t.run(ctx => ctx.db.insert('customers', { name, createdBy: 'test', createdAt: 1, updatedAt: 1 }));
  const snapshots = () => t.run(ctx => ctx.db.query('receiptSnapshots').collect());
  const documents = () => t.run(ctx => ctx.db.query('taxDocuments').collect());
  return { ...world, key, later, issuer, bill, order, pay, refund, payer, taxInvoice, invoice, list, get, other, snapshots, documents };
}

import type { TestConvexForDataModel } from 'convex-test';
import { ConvexError } from 'convex/values';
import { api } from '../_generated/api';
import type { DataModel, Id } from '../_generated/dataModel';
import type { Tender } from '../shared/orderMath';
import { resortTodayIso } from '../shared/time';

type Client = Pick<TestConvexForDataModel<DataModel>, 'query' | 'mutation'>;
export type Sale = {
  orderId: Id<'orders'>; idempotencyKey: string; expectedDue: number; expectedRevision: number; tenders: Tender[];
  /** The payer's revision as reviewed; left out, the payment names no customer (refused when the order has one). */
  expectedCustomerRevision?: number;
  /** The payer as reviewed; the order's payer now when left out. */
  expectedCustomerId?: Id<'customers'>;
  /** When the money came in; a payment is kept on its day at the resort. Now when left out. */
  effectiveAt?: number;
  notifyGuest?: boolean;
  /** Gift vouchers that pay a part; `tenders` hold the rest. */
  vouchers?: { voucherId: Id<'vouchers'>; paid: number; goodwill: number }[];
};

const DEVICE = 'test-till-device-aaaa', TAB = 'test-till-tab-aaaaaaa';
const commands = api.pos.commands;

/** One test device as a till: `load` goes with starting and instructing a payment, `at` with every step. */
export async function testTill(client: Client, deviceKey = DEVICE, tabKey = TAB) {
  const { tillId } = await client.mutation(api.commerce.tills.acknowledge, { deviceKey });
  return { at: { tillId, tabKey }, load: { tillId, deviceKey } };
}

function refuse({ code, message }: { code: string; message: string }): never {
  throw new ConvexError({ code, message });
}

/**
 * A whole sale in one call, step by step as Checkout takes it: start, each part instructed then taken, settle.
 * A refusal is thrown with the server's code and words; with nothing taken yet the order is released first, as
 * leaving the pay panel does. The same key again gives the first answer (`replayed`).
 */
export async function takePayment(client: Client, sale: Sale) {
  const { at, load } = await testTill(client);
  const payer = sale.expectedCustomerId ?? (await client.query(api.pos.orders.getOrder, { orderId: sale.orderId }))?.order.customerId;
  const legs = sale.tenders.map(({ method, amount }, index) => ({ key: `part-${index + 1}`, method, amount }));
  const started = await client.mutation(commands.startPaymentAttempt.startPaymentAttempt, {
    ...at, load, orderId: sale.orderId, clientKey: sale.idempotencyKey, expectedRevision: sale.expectedRevision, expectedDue: sale.expectedDue,
    businessDate: resortTodayIso(sale.effectiveAt ?? Date.now()), vouchers: sale.vouchers ?? [], legs,
    customers: payer && sale.expectedCustomerRevision !== undefined ? [{ customerId: payer, revision: sale.expectedCustomerRevision }] : [],
  });
  if (started.status === 'refused') refuse(started);
  if (started.status !== 'ready') throw new Error(`The order already has a payment: ${started.status}`);
  const attempt = { ...at, attemptId: started.attempt.attemptId, ownerRevision: started.attempt.ownerRevision };
  if (started.attempt.status !== 'settled') {
    for (const [index, { method, amount, received: handedOver }] of sale.tenders.entries()) {
      // Cash opens at the exact amount, as the panel does.
      const received = handedOver ?? amount;
      const legKey = `part-${index + 1}`;
      const armed = await client.mutation(commands.armPaymentLeg.armPaymentLeg, { ...attempt, load, legKey, ...(method === 'cash' ? { tendered: received } : {}) });
      if (armed.status !== 'instruct') {
        if (index === 0) await client.mutation(commands.cancelPaymentAttempt.cancelPaymentAttempt, attempt);
        if (armed.status === 'refused') refuse(armed);
        throw new Error(`The part was not instructed: ${armed.status}`);
      }
      const taken = await client.mutation(commands.recordPaymentLeg.recordPaymentLeg, { ...attempt, legKey, outcome: 'taken', ...(method === 'cash' ? { received } : {}) });
      if (taken.status === 'refused') refuse(taken);
    }
  }
  const settled = await client.mutation(commands.settleOrder.settlePaymentAttempt, { ...attempt, ...(sale.notifyGuest === undefined ? {} : { notifyGuest: sale.notifyGuest }) });
  if (settled.status === 'refused') refuse(settled);
  if (settled.status !== 'settled') throw new Error(`The sale was not saved: ${settled.status}`);
  return { receiptNumber: settled.receiptNumber, replayed: settled.replayed };
}

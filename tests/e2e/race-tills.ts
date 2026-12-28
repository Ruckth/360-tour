import { api } from '../../convex/_generated/api';
import type { Id } from '../../convex/_generated/dataModel';
import { resortTodayIso } from '../../convex/shared/time';
import { localBackendAs } from './backend';

/** Devices at the desk for the race specs: each is a client of its own, so their writes really arrive together. */

export const { settlePaymentAttempt } = api.pos.commands.settleOrder;
const { startPaymentAttempt } = api.pos.commands.startPaymentAttempt;

const signedIn = (role: 'OWNER' | 'CASHIER') => {
  const client = localBackendAs(role) ?? localBackendAs('OWNER');
  if (!client) throw new Error('This spec needs the integration backend’s own admin key.');
  return client;
};

/** One device at the desk: its own connection, till and browser tab. */
export async function till(role: 'OWNER' | 'CASHIER', name: string) {
  const backend = signedIn(role), deviceKey = `race-device-${name}-${crypto.randomUUID()}`, tabKey = `race-tab-${name}-${crypto.randomUUID()}`;
  const { tillId } = await backend.mutation(api.commerce.tills.acknowledge, { deviceKey });
  const start = async (orderId: Id<'orders'>, funding: { voucherId: Id<'vouchers'>; paid: number } | null) => {
    const { order, totals, customer, sessionGuests = [] } = (await backend.query(api.pos.orders.getOrder, { orderId }))!;
    // The bill's guest and whoever a package session is for, as the reviewed bill named them.
    const customers = [...new Map([...(customer && 'revision' in customer ? [{ customerId: customer._id, revision: customer.revision }] : []), ...sessionGuests].map((row) => [row.customerId, row])).values()];
    const started = await backend.mutation(startPaymentAttempt, {
      orderId, tillId, tabKey, load: { tillId, deviceKey }, clientKey: crypto.randomUUID(), expectedRevision: order.revision, expectedDue: totals.due,
      businessDate: resortTodayIso(), customers, vouchers: funding ? [{ ...funding, goodwill: 0 }] : [],
      legs: funding || !totals.due ? [] : [{ key: 'cash', method: 'cash', amount: totals.due }],
    });
    if (started.status !== 'ready') throw new Error(`The payment did not start: ${JSON.stringify(started)}`);
    return { attemptId: started.attempt.attemptId, ownerRevision: started.attempt.ownerRevision, tillId, tabKey };
  };
  return { backend, load: { tillId, deviceKey }, start };
}

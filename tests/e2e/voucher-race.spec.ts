import { api } from '../../convex/_generated/api';
import type { Id } from '../../convex/_generated/dataModel';
import { resortTodayIso } from '../../convex/shared/time';
import { localBackendAs } from './backend';
import { expect, test } from './fixtures';

/*
 * Four tills spend one gift voucher in the same moment, on a real Convex backend (the unit tests run one write at a
 * time, so they can't show this). Each till is a client of its own: one client sends its writes one after another.
 * Every payment was started while the money was still there; only the last step decides who gets it.
 */

const baht = (amount: number) => amount * 100;
const { startPaymentAttempt } = api.pos.commands.startPaymentAttempt;
const { settlePaymentAttempt } = api.pos.commands.settleOrder;

const signedIn = (role: 'OWNER' | 'CASHIER') => {
  const client = localBackendAs(role) ?? localBackendAs('OWNER');
  if (!client) throw new Error('This spec needs the integration backend’s own admin key.');
  return client;
};

/** One device at the desk: its own connection, till and browser tab. */
async function till(role: 'OWNER' | 'CASHIER', name: string) {
  const backend = signedIn(role), deviceKey = `voucher-race-device-${name}-${crypto.randomUUID()}`, tabKey = `voucher-race-tab-${name}-${crypto.randomUUID()}`;
  const { tillId } = await backend.mutation(api.commerce.tills.acknowledge, { deviceKey });
  const start = async (orderId: Id<'orders'>, funding: { voucherId: Id<'vouchers'>; paid: number } | null) => {
    const { order, totals } = (await backend.query(api.pos.orders.getOrder, { orderId }))!;
    const started = await backend.mutation(startPaymentAttempt, {
      orderId, tillId, tabKey, load: { tillId, deviceKey }, clientKey: crypto.randomUUID(), expectedRevision: order.revision, expectedDue: totals.due,
      businessDate: resortTodayIso(), customers: [], vouchers: funding ? [{ ...funding, goodwill: 0 }] : [],
      legs: funding ? [] : [{ key: 'cash', method: 'cash', amount: totals.due }],
    });
    if (started.status !== 'ready') throw new Error(`The payment did not start: ${JSON.stringify(started)}`);
    return { attemptId: started.attempt.attemptId, ownerRevision: started.attempt.ownerRevision, tillId, tabKey };
  };
  return { backend, load: { tillId, deviceKey }, start };
}

test('four tills at once can’t spend one voucher twice', async () => {
  test.setTimeout(90_000);
  const desk = await till('OWNER', 'desk'), { backend: owner } = desk;
  const tills = await Promise.all((['OWNER', 'CASHIER', 'OWNER', 'CASHIER'] as const).map((role, index) => till(role, String(index))));
  const rules = await owner.query(api.commerce.settings.getRules, {});
  const sell = async (vouchers: typeof rules.switches.vouchers) => owner.mutation(api.commerce.settings.updateRules, {
    expectedRevision: (await owner.query(api.commerce.settings.getRules, {})).revision, clientKey: crypto.randomUUID(), reason: 'Voucher race check', switches: { vouchers },
  });
  if (rules.switches.vouchers !== 'everyone') await sell('everyone');

  /** Sells one ฿1,000 voucher for cash, then lets the four tills pay a bill of `price` each with it, together. */
  const race = async (price: number) => {
    const sale = await owner.mutation(api.pos.vouchers.addToOrder, { item: { amount: baht(1_000) } });
    const payment = await desk.start(sale.orderId, null);
    await owner.mutation(api.pos.commands.armPaymentLeg.armPaymentLeg, { ...payment, load: desk.load, legKey: 'cash' });
    await owner.mutation(api.pos.commands.recordPaymentLeg.recordPaymentLeg, { ...payment, legKey: 'cash', outcome: 'taken', received: baht(1_000) });
    expect(await owner.mutation(settlePaymentAttempt, payment)).toMatchObject({ status: 'settled' });
    const issued = (await owner.query(api.pos.orders.getOrder, { orderId: sale.orderId }))!.commerce!.issuedBenefits[0]!.editHistory;
    if (issued.targetType !== 'voucher') throw new Error('The sale must make a voucher.');
    const voucherId = issued.targetId, { code } = await owner.mutation(api.pos.vouchers.openSlip, { voucherId });

    const bills: Id<'orders'>[] = [];
    while (bills.length < tills.length) {
      const { orderId } = await owner.mutation(api.pos.commands.addItem.addItem, { item: { kind: 'extra', name: 'Race item', price } });
      expect(await owner.mutation(api.pos.vouchers.enterCode, { orderId, code })).toMatchObject({ status: 'entered' });
      bills.push(orderId);
    }
    const payments = await Promise.all(tills.map((each, index) => each.start(bills[index]!, { voucherId, paid: price })));
    const answers = await Promise.all(tills.map(({ backend }, index) => backend.mutation(settlePaymentAttempt, payments[index]!)));
    const states = await Promise.all(bills.map(async (orderId) => (await owner.query(api.pos.orders.getOrder, { orderId }))!.order.state));
    return {
      left: (await owner.query(api.pos.vouchers.detail, { voucherId }))!, states,
      paid: answers.filter(({ status }) => status === 'settled').length,
      refused: answers.flatMap((answer) => (answer.status === 'refused' ? [answer.code] : [])),
    };
  };

  try {
    // All of it: one till gets the voucher, the others are told.
    const whole = await race(baht(1_000));
    expect(whole).toMatchObject({ paid: 1, refused: ['voucher_changed', 'voucher_changed', 'voucher_changed'], left: { paid: 0, goodwill: 0, state: 'usedUp' } });
    expect(whole.states.filter((state) => state === 'paid')).toHaveLength(1);
    // Part of it: ฿400 fits twice into ฿1,000, and what is left stays on the code.
    const part = await race(baht(400));
    expect(part).toMatchObject({ paid: 2, refused: ['voucher_changed', 'voucher_changed'], left: { paid: baht(200), state: 'active' } });
    expect(part.states.filter((state) => state === 'paid')).toHaveLength(2);
  } finally {
    if (rules.switches.vouchers !== 'everyone') await sell(rules.switches.vouchers);
  }
});

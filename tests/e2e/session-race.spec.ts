import { api } from '../../convex/_generated/api';
import type { Id } from '../../convex/_generated/dataModel';
import { addDays } from '../../convex/shared/dates';
import { resortTodayIso } from '../../convex/shared/time';
import { expect, test } from './fixtures';
import { settlePaymentAttempt, till } from './race-tills';

/*
 * Four tills use one package session in the same moment, on a real Convex backend (the unit tests run one write at a
 * time, so they can't show this). Every bill was opened and its payment started while the session was still there; only
 * the last step decides which visit gets it.
 */

const baht = (amount: number) => amount * 100;

test('four tills at once can’t use one session twice', async () => {
  test.setTimeout(90_000);
  const desk = await till('OWNER', 'desk'), { backend: owner } = desk;
  const tills = await Promise.all((['OWNER', 'CASHIER', 'OWNER', 'CASHIER'] as const).map((role, index) => till(role, String(index))));
  const service = (await owner.query(api.services.admin.listServices, {})).find((row) => row.status === 'active' && row.currency === 'THB' && row.staffIds.length > 0);
  if (!service) throw new Error('The integration seed needs an active service with assigned staff.');
  const [length] = (await owner.query(api.commerce.packages.packageServices, {})).find((row) => row.serviceId === service._id)!.options;
  if (!length) throw new Error('The service needs a length.');
  const { switches } = await owner.query(api.commerce.settings.getRules, {});
  const sell = async (sessionPackages: typeof switches.sessionPackages) => owner.mutation(api.commerce.settings.updateRules, {
    expectedRevision: (await owner.query(api.commerce.settings.getRules, {})).revision, clientKey: crypto.randomUUID(), reason: 'Session race check', switches: { sessionPackages },
  });
  if (switches.sessionPackages !== 'everyone') await sell('everyone');
  let day = addDays(resortTodayIso(), 40);
  /** A visit that names nobody yet, on a day of its own. */
  const visit = async () => {
    for (let tries = 0; tries < 30; tries++, day = addDays(day, 1)) {
      const [slot] = await owner.query(api.services.admin.findOpenSlots, { date: day, serviceId: service._id, staffId: service.staffIds[0]!, durationMin: length.durationMin });
      if (!slot) continue;
      day = addDays(day, 1);
      return (await owner.mutation(api.services.commands.createAppointment.createAppointment, { serviceId: service._id, staffId: service.staffIds[0]!, durationMin: length.durationMin, start: slot.start, guestName: 'Race guest', guestPhone: '' })).appointmentId;
    }
    throw new Error('No open time in a month.');
  };

  /** Sells a package of `units` sessions for cash, then lets the four tills pay a visit each with it, together. */
  const race = async (units: number) => {
    const customerId = await owner.mutation(api.pos.customers.createCustomer, { name: `Race guest ${crypto.randomUUID().slice(0, 8)}` });
    const { packageId } = await owner.mutation(api.commerce.packages.savePackage, {
      name: `Race ${units}`, price: baht(1_000), days: 180, allowTransfer: true, onSale: true, contents: [{ kind: 'session', units, serviceIds: [service._id], durationMins: [length.durationMin], ...(length.price === null ? { referenceUnitPrice: baht(1_000) } : {}) }],
    });
    const offer = (await owner.query(api.pos.packages.forSale, {})).find((row) => row.packageId === packageId)!;
    const sale = await owner.mutation(api.pos.packages.addToOrder, { customerId, packageId, versionId: offer.versionId, choices: [] });
    const payment = await desk.start(sale.orderId, null);
    await owner.mutation(api.pos.commands.armPaymentLeg.armPaymentLeg, { ...payment, load: desk.load, legKey: 'cash' });
    await owner.mutation(api.pos.commands.recordPaymentLeg.recordPaymentLeg, { ...payment, legKey: 'cash', outcome: 'taken', received: baht(1_000) });
    expect(await owner.mutation(settlePaymentAttempt, payment)).toMatchObject({ status: 'settled' });
    const issued = (await owner.query(api.pos.orders.getOrder, { orderId: sale.orderId }))!.commerce!.issuedBenefits[0]!.editHistory;
    if (issued.targetType !== 'grant') throw new Error('The sale must give sessions.');
    const grantId = issued.targetId;

    const bills: Id<'orders'>[] = [];
    while (bills.length < tills.length) {
      const appointmentId = await visit();
      const { orderId } = await owner.mutation(api.pos.commands.attach.attach, { appointmentId });
      await owner.mutation(api.pos.commands.linkCustomer.linkCustomer, { orderId, customerId });
      const line = (await owner.query(api.pos.orders.getOrder, { orderId }))!.lines.find((row) => row.appointmentId === appointmentId)!;
      await owner.mutation(api.pos.packages.useSession, { lineId: line._id, grantId, confirmGuest: true });
      bills.push(orderId);
    }
    const payments = await Promise.all(tills.map((each, index) => each.start(bills[index]!, null)));
    const answers = await Promise.all(tills.map(({ backend }, index) => backend.mutation(settlePaymentAttempt, payments[index]!)));
    const states = await Promise.all(bills.map(async (orderId) => (await owner.query(api.pos.orders.getOrder, { orderId }))!.order.state));
    return {
      left: (await owner.query(api.pos.packages.detail, { grantId }))!, closed: states.filter((state) => state === 'paid').length,
      paid: answers.filter(({ status }) => status === 'settled').length,
      refused: answers.flatMap((answer) => (answer.status === 'refused' ? [answer.code] : [])),
    };
  };

  try {
    // One session: one visit gets it, the other tills are told.
    expect(await race(1)).toMatchObject({ paid: 1, closed: 1, refused: ['coverage_changed', 'coverage_changed', 'coverage_changed'], left: { paid: 0, used: 1, state: 'usedUp' } });
    // Three sessions: three visits, never a fourth.
    expect(await race(3)).toMatchObject({ paid: 3, closed: 3, refused: ['coverage_changed'], left: { paid: 0, used: 3, state: 'usedUp' } });
  } finally {
    if (switches.sessionPackages !== 'everyone') await sell(switches.sessionPackages);
  }
});

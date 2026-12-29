// @vitest-environment edge-runtime
import { convexTest } from 'convex-test';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { api, internal } from './_generated/api';
import { replyCardFromTool } from './shared/replyCards';
import { createHarness, guestSession } from './testing/harness';

// The first test also loads every Convex module.
vi.setConfig({ testTimeout: 60_000 });
// Nothing is run from the schedule here: each step of the reply is taken by hand.
beforeEach(() => { vi.useFakeTimers(); });
afterEach(() => { vi.clearAllTimers(); vi.useRealTimers(); });

const siteUrl = 'https://resort.example';
/** The spa booking tool's own result for a treatment that needs a deposit, as the website chat gets it. */
const deposit = {
  confirmationCode: 'SVC-2027-ABC123', service: 'Thai massage', date: '2027-03-01', time: '10:00', durationMin: 60,
  minimum: 1500, maximum: 2500, dueNow: 500, currency: 'THB', status: 'pending_deposit',
  paymentUrl: `${siteUrl}/booking/pay?appointmentId=a1&token=t1`,
};

/** A website reply taken through the worker's own two steps, with the card the turn made. */
async function replyWith(card: unknown) {
  const t = createHarness(convexTest);
  const session = await guestSession(t);
  const { eventId } = await t.mutation(api.messaging.chat.sendMessage, { ...session, clientMessageId: 'client-message-000001', content: 'Yes, book it', locale: 'en' });
  const claimToken = 'pay-card-test';
  await t.mutation(internal.messaging.worker.claim, { eventId, token: claimToken });
  await t.mutation(internal.messaging.worker.prepareDispatch, { eventId, claimToken, text: 'Booked. Please pay the deposit.', model: 'test', ...(card ? { cardJson: JSON.stringify(card) } : {}) });
  await t.mutation(internal.messaging.worker.commitTurn, { eventId, claimToken });
  return (await t.query(api.messaging.chat.getMessages, session)).find(row => row.role === 'assistant')!;
}

it('gives the website chat the pay button chat apps get (A04: 144)', async () => {
  const card = replyCardFromTool({ name: 'confirm_service_booking', args: {}, result: JSON.stringify(deposit) }, { siteUrl, locale: 'th' });
  const reply = await replyWith(card);
  expect(reply.payCard).toEqual([{ title: 'Thai massage', lines: expect.arrayContaining(['SVC-2027-ABC123']), label: 'ชำระเงิน', url: deposit.paymentUrl }]);
});

it('adds nothing to a reply with nothing to pay', async () => {
  expect(await replyWith(replyCardFromTool({ name: 'confirm_service_booking', args: {}, result: JSON.stringify({ ...deposit, paymentUrl: undefined }) }, { siteUrl }))).not.toHaveProperty('payCard');
  expect(await replyWith(undefined)).not.toHaveProperty('payCard');
});

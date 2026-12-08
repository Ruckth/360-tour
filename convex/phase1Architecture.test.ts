// @vitest-environment edge-runtime
import { convexTest } from 'convex-test';
import { afterEach, expect, it, vi } from 'vitest';
import { api, internal } from './_generated/api';
import { createHarness } from './testing/harness';
import { percentageOf, roundRatio, bahtToSatang } from './shared/money';

afterEach(() => { vi.unstubAllEnvs(); vi.unstubAllGlobals(); vi.restoreAllMocks(); });

it('seeds the demo-resort scenario from empty', async () => {
  const t = createHarness(convexTest);
  const empty = await t.mutation(internal.maintenance.seed.seedAll, { scenario: 'empty' });
  expect(Object.values(empty.counts).every(count => count === 0)).toBe(true);
  const demo = await t.mutation(internal.maintenance.seed.seedAll, { scenario: 'demo-resort' });
  expect(demo.counts).toMatchObject({ properties: 3, tourScenes: 5, reviews: 0, reviewStats: 0, tourSnippets: 4, staff: 5, services: 6, appointments: 4, bookings: 2, bookingPayments: 1, orders: 3, orderLines: 1, conversations: 1, messages: 1, siteSettings: 1, cashierRules: 1, businessFacts: 1 });
  const rooms = await t.run(ctx => ctx.db.query('tourScenes').take(5));
  expect(rooms).toHaveLength(5);
  expect(rooms.every(room => room.ordinaryTourCertified)).toBe(true);
  const stay = await t.run(ctx => ctx.db.get(demo.bookings[0].bookingId));
  expect(stay).toMatchObject({ amountPaid: 1445000, amountRefunded: 0, paymentStatus: 'paid', guestEmailsOff: true });
  expect(await t.query(api.messaging.chat.getMessages, { ...demo.conversation! })).toMatchObject([{ role: 'user' }]);
  await expect(t.mutation(internal.maintenance.seed.seedAll, { scenario: 'demo-resort' })).rejects.toThrow('empty database');
  const busy = await createHarness(convexTest).mutation(internal.maintenance.seed.seedAll, { scenario: 'busy-weekend' });
  expect(busy.counts.bookings).toBe(6);
  expect(busy.counts.availability).toBe(12);
});

it('charges Stripe the stored satang amount', async () => {
  const t = createHarness(convexTest);
  const seed = await t.mutation(internal.maintenance.seed.seedAll, { scenario: 'demo-resort' });
  const stay = seed.bookings[1];
  const booking = (await t.run(ctx => ctx.db.get(stay.bookingId)))!;
  vi.stubEnv('STRIPE_SECRET_KEY', 'test-only'); vi.stubEnv('SITE_URL', 'https://example.test');
  const call = vi.fn(async (_url: string, init?: RequestInit) => {
    const form = init!.body as URLSearchParams;
    expect(form.get('line_items[0][price_data][unit_amount]')).toBe(String(booking.total));
    expect(booking.total).toBe(765000);
    return new Response(JSON.stringify({ id: 'cs_satang', url: 'https://checkout.stripe.com/satang', expires_at: Math.floor(Date.now() / 1000) + 3600 }));
  });
  vi.stubGlobal('fetch', call);
  await t.action(api.bookings.payments.stripe.createCheckout, stay);
  expect(call).toHaveBeenCalledTimes(1);
  const args = { bookingId: stay.bookingId, sessionId: 'cs_satang', amountTotal: booking.total, currency: 'thb', paymentIntentId: 'pi_satang' };
  await t.mutation(internal.bookings.payments.stripe.completeCheckout, args);
  await t.mutation(internal.bookings.payments.stripe.completeCheckout, args);
  expect(await t.run(ctx => ctx.db.query('bookingPayments').withIndex('by_bookingId_and_recordedAt', q => q.eq('bookingId', stay.bookingId)).take(10))).toMatchObject([{ amount: booking.total }]);
});

it('acknowledges Stripe events for deleted bookings', async () => {
  const t = createHarness(convexTest);
  const demo = await t.mutation(internal.maintenance.seed.seedAll, { scenario: 'demo-resort' });
  const bookingId = demo.bookings[1].bookingId;
  await t.run(ctx => ctx.db.delete(bookingId));
  vi.stubEnv('STRIPE_WEBHOOK_SECRET', 'whsec_test_only');
  vi.stubEnv('ARCH_MONEY_CUTOVER_AT', String(Date.now()));
  const created = Math.floor(Date.now() / 1000) - 1;
  const event = { id: 'evt_deleted', created, type: 'checkout.session.completed', data: { object: { id: 'cs_deleted', client_reference_id: bookingId, payment_status: 'paid', amount_total: 765000, currency: 'thb', payment_intent: 'pi_deleted' } } };
  async function deliver(body: unknown) {
    const payload = JSON.stringify(body), encoder = new TextEncoder();
    const key = await crypto.subtle.importKey('raw', encoder.encode('whsec_test_only'), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
    const signature = Array.from(new Uint8Array(await crypto.subtle.sign('HMAC', key, encoder.encode(`${created}.${payload}`))), b => b.toString(16).padStart(2, '0')).join('');
    return t.fetch('/stripe/webhook', { method: 'POST', body: payload, headers: { 'stripe-signature': `t=${created},v1=${signature}` } });
  }
  expect((await deliver(event)).status).toBe(200);
  expect((await deliver(event)).status).toBe(200);
  expect((await deliver({ id: 'evt_refund_deleted', created, type: 'charge.refunded', data: { object: { id: 'ch_deleted', payment_intent: 'pi_deleted', amount: 765000, amount_refunded: 100, currency: 'thb' } } })).status).toBe(200);
  const orphans = await t.run(ctx => ctx.db.query('recordChanges').withIndex('by_entityType_and_recordedAt', q => q.eq('entityType', 'stripe_orphan')).take(10));
  expect(orphans).toHaveLength(2);
  expect(orphans.every(row => row.kind === 'orphaned')).toBe(true);
});

it('uses exact signed half rounding and rejects fractional persisted money', () => {
  expect(percentageOf(1005, 1000)).toBe(101);
  expect(roundRatio(-201, 2)).toBe(-101);
  expect(bahtToSatang(1.005)).toBe(101);
  expect(() => percentageOf(1.5, 1000)).toThrow('integer satang');
  expect(() => percentageOf(10000, 10001)).toThrow('basis points');
});

it('deduplicates channel event keys within their channel only', async () => {
  const t = createHarness(convexTest);
  for (const channel of ['line', 'facebook', 'instagram', 'whatsapp'] as const) {
    const args = { channel, events: [{ eventKey: 'same-provider-key', eventType: 'unsupported' as const }] };
    expect(await t.mutation(internal.messaging.ingress.accept, args)).toEqual({ accepted: 1 });
    expect(await t.mutation(internal.messaging.ingress.accept, args)).toEqual({ accepted: 0 });
  }
  const events = await t.run(ctx => ctx.db.query('channelEvents').collect());
  expect(events.map(event => event.channel).sort()).toEqual(['facebook', 'instagram', 'line', 'whatsapp']);
});

async function signedStripeDelivery(t: ReturnType<typeof createHarness>, event: unknown) {
  const timestamp = Math.floor(Date.now() / 1000);
  const payload = JSON.stringify(event), encoder = new TextEncoder();
  const key = await crypto.subtle.importKey('raw', encoder.encode('whsec_cutover_test'), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  const bytes = new Uint8Array(await crypto.subtle.sign('HMAC', key, encoder.encode(`${timestamp}.${payload}`)));
  const signature = Array.from(bytes, byte => byte.toString(16).padStart(2, '0')).join('');
  return t.fetch('/stripe/webhook', { method: 'POST', body: payload, headers: { 'stripe-signature': `t=${timestamp},v1=${signature}` } });
}

it('acknowledges pre-cutover malformed and foreign Stripe booking references without losing later completion evidence', async () => {
  const t = createHarness(convexTest);
  await t.mutation(internal.maintenance.seed.seedAll, { scenario: 'demo-resort' });
  const foreign = (await t.run(ctx => ctx.db.query('properties').first()))!._id;
  vi.stubEnv('STRIPE_WEBHOOK_SECRET', 'whsec_cutover_test');
  vi.stubEnv('ARCH_MONEY_CUTOVER_AT', String(Date.now()));
  const created = Math.floor(Date.now() / 1000) - 1;
  for (const [i, bookingId] of ['not-a-convex-id', foreign].entries()) {
    // An expiry and a captured payment can refer to the same session; both must survive deduplication.
    for (const type of ['checkout.session.expired', 'checkout.session.completed']) {
      const event = { id: `evt_${i}_${type}`, created, type, data: { object: { id: `cs_invalid_${i}`, client_reference_id: bookingId, payment_status: 'paid', amount_total: 10050, currency: 'thb', payment_intent: `pi_invalid_${i}` } } };
      expect((await signedStripeDelivery(t, event)).status).toBe(200);
      expect((await signedStripeDelivery(t, event)).status).toBe(200);
    }
  }
  const orphans = await t.run(ctx => ctx.db.query('recordChanges').withIndex('by_entityType_and_recordedAt', q => q.eq('entityType', 'stripe_orphan')).take(10));
  expect(orphans).toHaveLength(4);
  expect(orphans.filter(row => row.after?.type === 'checkout')).toHaveLength(2);
});

it('keeps post-cutover orphaned money visible as failed Stripe deliveries for reconciliation', async () => {
  const t = createHarness(convexTest);
  vi.stubEnv('STRIPE_WEBHOOK_SECRET', 'whsec_cutover_test');
  vi.stubEnv('ARCH_MONEY_CUTOVER_AT', String(Date.now() - 60_000));
  const event = { id: 'evt_late_payment', created: Math.floor(Date.now() / 1000), type: 'checkout.session.completed', data: { object: { id: 'cs_late_payment', client_reference_id: 'missing-after-reset', payment_status: 'paid', amount_total: 10050, currency: 'thb', payment_intent: 'pi_late_payment' } } };
  expect((await signedStripeDelivery(t, event)).status).toBe(500);
  expect((await signedStripeDelivery(t, event)).status).toBe(500);
  const orphans = await t.run(ctx => ctx.db.query('recordChanges').withIndex('by_entityType_and_recordedAt', q => q.eq('entityType', 'stripe_orphan')).take(10));
  expect(orphans).toHaveLength(1);
  expect(orphans[0].after).toMatchObject({ type: 'checkout', amount: 10050, currency: 'thb', paymentIntentId: 'pi_late_payment' });
});

// ── W1a-2: stay checkout events over the signed webhook ─────────────────────────────────────────

it('holds a stay while Stripe confirms a completed but unpaid checkout, replays redeliveries and frees it when the payment fails', async () => {
  const t = createHarness(convexTest);
  const seed = await t.mutation(internal.maintenance.seed.seedAll, { scenario: 'demo-resort' });
  const stay = seed.bookings[1];
  vi.stubEnv('STRIPE_SECRET_KEY', 'sk_test_events'); vi.stubEnv('STRIPE_WEBHOOK_SECRET', 'whsec_cutover_test'); vi.stubEnv('SITE_URL', 'https://example.test');
  vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify({ id: 'cs_async', url: 'https://checkout.stripe.com/async', expires_at: Math.floor(Date.now() / 1000) + 3600 }))));
  await t.action(api.bookings.payments.stripe.createCheckout, stay);
  const booking = (await t.run(ctx => ctx.db.get(stay.bookingId)))!;
  const session = { id: 'cs_async', client_reference_id: stay.bookingId, amount_total: booking.total, currency: 'thb', metadata: { bookingId: stay.bookingId, attempt: '1', method: 'card' } };
  const created = Math.floor(Date.now() / 1000);
  const processing = { id: 'evt_processing', created, api_version: '2026-11-18.endive', type: 'checkout.session.completed', data: { object: { ...session, payment_status: 'unpaid' } } };
  expect((await signedStripeDelivery(t, processing)).status).toBe(200);
  expect((await signedStripeDelivery(t, processing)).status).toBe(200);
  const held = (await t.run(ctx => ctx.db.get(stay.bookingId)))!;
  expect(held).toMatchObject({ paymentStatus: 'pending', stripeCheckoutSessionId: 'cs_async' });
  expect(held.stripeCheckoutProcessingAt).toBeTypeOf('number');
  expect(held.stripeCheckoutExpiresAt).toBeGreaterThan(Date.now() + 71 * 60 * 60_000);
  // Nothing new starts on the stay while the money is on its way.
  await expect(t.action(api.bookings.payments.stripe.createCheckout, stay)).rejects.toThrow('checking your payment');
  expect((await t.query(api.bookings.transferChecks.stayPayOptions, stay)).hosted.processing).toBe(true);
  // The success page says Stripe is still confirming (WIRE-1 M13).
  const guestView = () => t.query(api.bookings.bookings.getById, { id: stay.bookingId, accessToken: stay.accessToken });
  expect((await guestView())?.paymentProcessing).toBe(true);
  expect(await t.run(ctx => ctx.db.query('stayGatewayEvents').collect())).toMatchObject([{ eventId: 'evt_processing', kind: 'processing', state: 'waiting', apiVersion: '2026-11-18.endive' }]);
  // A failed payment closes the session at once; the confirmed stay can pay again.
  const failed = { id: 'evt_failed', created, type: 'checkout.session.async_payment_failed', data: { object: { ...session, payment_status: 'unpaid' } } };
  expect((await signedStripeDelivery(t, failed)).status).toBe(200);
  const freed = (await t.run(ctx => ctx.db.get(stay.bookingId)))!;
  expect(freed.stripeCheckoutSessionId).toBeUndefined();
  expect(freed.stripeCheckoutProcessingAt).toBeUndefined();
  expect(await guestView()).not.toHaveProperty('paymentProcessing');
  expect((await t.run(ctx => ctx.db.query('stayGatewayEvents').collect())).map(row => [row.kind, row.state])).toEqual([['processing', 'done'], ['closed_unpaid', 'done']]);
  // A refund status for money that is not (yet) a stay's is acknowledged and kept without a stay, for no one to act on.
  const refund = { id: 'evt_refund_other', created, type: 'refund.updated', data: { object: { id: 're_other', payment_intent: 'pi_other', amount: 100, currency: 'thb', status: 'pending' } } };
  expect((await signedStripeDelivery(t, refund)).status).toBe(200);
  const kept = (await t.run(ctx => ctx.db.query('stayGatewayEvents').collect()))[2];
  expect(kept).toMatchObject({ objectId: 're_other', paymentIntentId: 'pi_other', state: 'done' });
  expect(kept.bookingId).toBeUndefined();
});

it('confirms a processing stay once from async_payment_succeeded and replays an older legacy completion of the same session', async () => {
  const t = createHarness(convexTest);
  const seed = await t.mutation(internal.maintenance.seed.seedAll, { scenario: 'demo-resort' });
  const stay = seed.bookings[1];
  vi.stubEnv('STRIPE_SECRET_KEY', 'sk_test_events'); vi.stubEnv('STRIPE_WEBHOOK_SECRET', 'whsec_cutover_test'); vi.stubEnv('SITE_URL', 'https://example.test');
  vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify({ id: 'cs_paid', url: 'https://checkout.stripe.com/paid', expires_at: Math.floor(Date.now() / 1000) + 3600 }))));
  await t.action(api.bookings.payments.stripe.createCheckout, stay);
  const booking = (await t.run(ctx => ctx.db.get(stay.bookingId)))!;
  const session = { id: 'cs_paid', client_reference_id: stay.bookingId, amount_total: booking.total, currency: 'thb', payment_intent: 'pi_paid', payment_method_types: ['card'], metadata: { bookingId: stay.bookingId, attempt: '1', method: 'card' } };
  const created = Math.floor(Date.now() / 1000);
  expect((await signedStripeDelivery(t, { id: 'evt_unpaid', created, type: 'checkout.session.completed', data: { object: { ...session, payment_status: 'unpaid' } } })).status).toBe(200);
  const succeeded = { id: 'evt_succeeded', created, type: 'checkout.session.async_payment_succeeded', data: { object: { ...session, payment_status: 'paid' } } };
  expect((await signedStripeDelivery(t, succeeded)).status).toBe(200);
  expect((await signedStripeDelivery(t, succeeded)).status).toBe(200);
  // An older-style completion of the same session (no attempt, no method types) is a replay, not new money.
  const legacy = { id: 'evt_legacy', created, type: 'checkout.session.completed', data: { object: { id: 'cs_paid', client_reference_id: stay.bookingId, amount_total: booking.total, currency: 'thb', payment_intent: 'pi_paid', payment_status: 'paid' } } };
  expect((await signedStripeDelivery(t, legacy)).status).toBe(200);
  const paid = (await t.run(ctx => ctx.db.get(stay.bookingId)))!;
  expect(paid).toMatchObject({ paymentStatus: 'paid' });
  expect(paid.stripeCheckoutProcessingAt).toBeUndefined();
  const payments = await t.run(ctx => ctx.db.query('bookingPayments').withIndex('by_providerPaymentIntentId', q => q.eq('providerPaymentIntentId', 'pi_paid')).take(5));
  expect(payments).toMatchObject([{ amount: booking.total, provider: 'stripe', tender: 'card' }]);
  expect((await t.run(ctx => ctx.db.query('stayGatewayEvents').collect())).map(row => [row.eventId, row.kind, row.state]))
    .toEqual([['evt_unpaid', 'processing', 'done'], ['evt_succeeded', 'captured', 'done'], ['evt_legacy', 'captured', 'done']]);
});

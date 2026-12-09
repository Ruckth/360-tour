// @vitest-environment edge-runtime
import { convexTest } from 'convex-test';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { api, internal } from '../_generated/api';
import type { Id } from '../_generated/dataModel';
import schema from '../schema';
import { asTestOwner } from '../testing/staff.test-support';
import { stripeGateway } from './payments/stripeGateway';

/**
 * W1b-2 conformance: Stripe behind the gateway contract, driven through a fake Stripe that keeps
 * idempotency keys like the real one. A lost create reply, a webhook whose read fails once, a payment
 * still processing when our hold ends, a second event for the same capture, a lost refund reply.
 */

const modules = import.meta.glob('/convex/**/*.ts');
const SECRET = 'whsec_gateway';
const NOW = Date.UTC(2026, 11, 1, 5);
const HOUR = 60 * 60_000;
const KEY = 'guest-attempt-1';
const GIFT = { kind: 'gift' as const, offerVersion: 1, giftOrderKey: 'gift-order-1' };

beforeEach(() => { vi.useFakeTimers(); vi.setSystemTime(NOW); });
afterEach(() => { vi.useRealTimers(); vi.unstubAllEnvs(); vi.unstubAllGlobals(); vi.restoreAllMocks(); });

type StripeObject = Record<string, unknown> & { id: string };
type Call = { route: string; key: string | null; body: string };

/** A fake Stripe: objects by id, replies kept per idempotency key, and one-shot failures. */
function fakeStripe() {
  const objects = new Map<string, StripeObject>();
  const keyed = new Map<string, StripeObject>();
  const calls: Call[] = [];
  /** Routes whose next call never reaches Stripe. */
  const down = new Set<string>();
  /** Routes whose next call is done at Stripe, but the reply is lost. */
  const lost = new Set<string>();
  /** Routes whose next call gets this reply instead. */
  const replies = new Map<string, { status: number; body: unknown }>();
  let next = 0;
  const reply = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status });
  const fail = (message: string) => reply({ error: { type: 'invalid_request_error', message } }, 400);

  function handle(method: string, path: string, params: URLSearchParams, idempotencyKey: string | null): Response {
    const [, kind, id, verb] = path.split('/');
    const keep = (object: StripeObject) => { objects.set(object.id, object); if (idempotencyKey) keyed.set(idempotencyKey, object); return reply(object); };
    if (idempotencyKey && keyed.has(idempotencyKey) && method === 'POST' && !verb) return reply(keyed.get(idempotencyKey));
    if (method === 'POST' && kind === 'checkout' && id === 'sessions' && !verb) {
      const session = `cs_test_${++next}`;
      return keep({
        id: session, object: 'checkout.session', status: 'open', payment_status: 'unpaid', url: `https://checkout.stripe.com/c/${session}`,
        amount_total: Number(params.get('line_items[0][price_data][unit_amount]')), currency: params.get('line_items[0][price_data][currency]'),
        metadata: { onlineAttemptKey: params.get('metadata[onlineAttemptKey]') }, payment_intent: null,
      });
    }
    if (kind === 'checkout') {
      const session = objects.get(verb ?? '');
      if (!session) return reply({ error: { type: 'invalid_request_error' } }, 404);
      if (method === 'GET') {
        const intent = typeof session.payment_intent === 'string' ? objects.get(session.payment_intent) : null;
        return reply(intent ? { ...session, payment_intent: intent } : session);
      }
      if (session.status !== 'open') return fail('Only open sessions can be expired.');
      session.status = 'expired';
      return reply(session);
    }
    if (method === 'POST' && kind === 'payment_intents' && !id) {
      return keep({
        id: `pi_test_${++next}`, object: 'payment_intent', status: 'requires_action', amount: Number(params.get('amount')), currency: params.get('currency'),
        metadata: { onlineAttemptKey: params.get('metadata[onlineAttemptKey]') },
        next_action: { promptpay_display_qr_code: { data: 'promptpay-qr-data', image_url_png: 'https://qr.stripe.com/test.png' } },
      });
    }
    if (kind === 'payment_intents') {
      const intent = objects.get(id);
      if (!intent) return reply({ error: { type: 'invalid_request_error' } }, 404);
      if (method === 'GET') return reply(intent);
      if (intent.status !== 'requires_action') return fail('This PaymentIntent cannot be canceled.');
      intent.status = 'canceled';
      return reply(intent);
    }
    if (method === 'POST' && kind === 'refunds') {
      return keep({ id: `re_test_${++next}`, object: 'refund', status: 'pending', payment_intent: params.get('payment_intent'), amount: Number(params.get('amount')) });
    }
    if (method === 'GET' && kind === 'refunds' && objects.has(id)) return reply(objects.get(id));
    return reply({ error: { type: 'invalid_request_error' } }, 404);
  }

  const fetch = vi.fn(async (input: string, init?: RequestInit) => {
    const url = new URL(input);
    const method = init?.method ?? 'GET';
    const path = url.pathname.replace(/^\/v1/, '');
    const body = method === 'POST' ? String(init?.body ?? '') : url.search.slice(1);
    const idempotencyKey = new Headers(init?.headers).get('Idempotency-Key');
    const route = `${method} ${path}`;
    calls.push({ route, key: idempotencyKey, body });
    if (down.delete(route)) throw new TypeError('fetch failed');
    const override = replies.get(route);
    if (override) { replies.delete(route); return reply(override.body, override.status); }
    const response = handle(method, path, new URLSearchParams(body), idempotencyKey);
    if (lost.delete(route)) throw new TypeError('connection reset');
    return response;
  });
  const object = (id: string) => objects.get(id)!;
  /** The guest paid on Stripe's page: the session completes with its PaymentIntent. */
  const paySession = (sessionId: string, amount?: number) => {
    const session = object(sessionId);
    const intent = `pi_paid_${++next}`;
    objects.set(intent, { id: intent, object: 'payment_intent', status: 'succeeded', amount_received: amount ?? session.amount_total, currency: session.currency });
    Object.assign(session, { status: 'complete', payment_status: 'paid', payment_intent: intent, ...(amount ? { amount_total: amount } : {}) });
    return intent;
  };
  return { fetch, calls, objects, object, down, lost, replies, paySession, routeCalls: (route: string) => calls.filter(call => call.route === route) };
}

async function setup({ embedded = false } = {}) {
  vi.stubEnv('STRIPE_SECRET_KEY', 'sk_test_gateway');
  vi.stubEnv('STRIPE_WEBHOOK_SECRET', SECRET);
  const stripe = fakeStripe();
  vi.stubGlobal('fetch', stripe.fetch);
  const t = convexTest(schema, modules);
  const owner = await asTestOwner(t, { email: 'owner@example.com', emailVerified: true, tokenIdentifier: 'owner', name: 'Desk Owner' });
  const { orderId } = await owner.mutation(api.pos.commands.addItem.addItem, { item: { kind: 'extra', name: 'Sunset dinner', price: 60000 } });
  await t.run(async ctx => {
    const customerId = await ctx.db.insert('customers', {
      name: 'Owner', email: 'owner@example.com', emailNormalized: 'owner@example.com', revision: 0, createdBy: 'owner', createdAt: 1, updatedAt: 1,
    });
    await ctx.db.patch(orderId, { customerId });
    await ctx.db.insert('siteSettings', {
      key: 'default', updatedAt: 1, updatedByEmail: 'owner@example.com',
      guestPaymentConfig: {
        revision: 1, guestOrderPay: true, updatedAt: 1, updatedByEmail: 'owner@example.com',
        ...(embedded ? { stripeEmbeddedPromptPay: true, stripeEmbeddedPromptPayTrialEmail: 'owner@example.com' } : {}),
      },
    });
  });
  const start = (overrides: { method?: 'card' | 'promptpay'; mode?: 'hosted' | 'embedded' } = {}) =>
    t.action(internal.pos.onlinePayments.startGatewayPayment, {
      orderId, attemptKey: KEY, method: 'card', mode: 'hosted', saleOrigin: 'guest_web', locale: 'th', source: GIFT,
      returnUrl: 'https://example.com/pay/return', ...overrides,
    });
  const attempt = () => t.run(ctx => ctx.db.query('onlinePaymentAttempts').withIndex('by_attemptKey', q => q.eq('attemptKey', KEY)).unique()).then(row => row!);
  const order = () => t.run(ctx => ctx.db.get(orderId)).then(row => row!);
  const events = () => t.run(ctx => ctx.db.query('onlinePaymentEvents').collect());
  const refunds = () => t.run(ctx => ctx.db.query('onlineRefunds').collect());
  const payments = () => t.run(ctx => ctx.db.query('orderPayments').withIndex('by_orderId', q => q.eq('orderId', orderId)).collect());
  const drainEvents = async () => {
    for (const event of await events()) if (event.state === 'pending') await t.action(internal.pos.onlinePayments.drainProviderEvent, { eventId: event._id });
  };
  const drainRefund = (refundId: Id<'onlineRefunds'>) => t.action(internal.pos.onlinePayments.drainRefund, { refundId });
  const check = () => t.action(internal.pos.onlinePayments.checkAttempt, { attemptKey: KEY });
  return { t, owner, orderId, stripe, start, attempt, order, events, refunds, payments, drainEvents, drainRefund, check };
}

type Setup = Awaited<ReturnType<typeof setup>>;

let sequence = 0;
async function deliver(t: Setup['t'], type: string, object: unknown, { id = `evt_gateway_${++sequence}`, secret = SECRET } = {}) {
  const timestamp = Math.floor(Date.now() / 1000);
  const payload = JSON.stringify({ id, type, created: timestamp, data: { object } });
  const encoder = new TextEncoder();
  const key = await crypto.subtle.importKey('raw', encoder.encode(secret), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  const bytes = new Uint8Array(await crypto.subtle.sign('HMAC', key, encoder.encode(`${timestamp}.${payload}`)));
  const signature = Array.from(bytes, byte => byte.toString(16).padStart(2, '0')).join('');
  return (await t.fetch('/stripe/webhook', { method: 'POST', body: payload, headers: { 'stripe-signature': `t=${timestamp},v1=${signature}` } })).status;
}

it('freezes the create input and key, and retries a lost reply with the same key and body only inside the window', async () => {
  const h = await setup();
  h.stripe.lost.add('POST /checkout/sessions');
  await expect(h.start()).resolves.toMatchObject({ state: 'reserved', amountMinor: 60000, currency: 'THB', presentation: null });
  const frozen = await h.attempt();
  expect(frozen.providerRequest).toMatchObject({ idempotencyKey: `order-attempt:${KEY}`, tries: 1, windowEndsAt: NOW + 24 * HOUR, input: { amountMinor: 60000, method: 'card', mode: 'hosted', providerExpiresAt: NOW + HOUR } });
  expect(frozen.providerResponse).toMatchObject({ kind: 'unknown' });
  // The bill stays held while the outcome is unknown.
  expect((await h.order()).activeOnlineAttemptId).toBe(frozen._id);

  await h.t.action(internal.pos.onlinePayments.retryCreate, { attemptKey: KEY });
  const view = await h.start();
  expect(view).toMatchObject({ state: 'presented', presentation: { kind: 'redirect', href: 'https://checkout.stripe.com/c/cs_test_1' } });
  const sent = h.stripe.routeCalls('POST /checkout/sessions');
  expect(sent).toHaveLength(2);
  expect(new Set(sent.map(call => call.key))).toEqual(new Set([`order-attempt:${KEY}`]));
  expect(sent[1].body).toBe(sent[0].body);
  // Stripe made one session; our metadata names the attempt, the bill and the server's amount.
  expect([...h.stripe.objects.keys()]).toEqual(['cs_test_1']);
  const body = new URLSearchParams(sent[0].body);
  expect(Object.fromEntries(['client_reference_id', 'metadata[onlineAttemptKey]', 'payment_intent_data[metadata][orderId]', 'line_items[0][price_data][unit_amount]', 'expires_at', 'locale'].map(name => [name, body.get(name)])))
    .toEqual({ client_reference_id: KEY, 'metadata[onlineAttemptKey]': KEY, 'payment_intent_data[metadata][orderId]': h.orderId, 'line_items[0][price_data][unit_amount]': '60000', expires_at: String((NOW + HOUR) / 1000), locale: 'th' });
  // A reload shows the same page and sends nothing.
  await expect(h.start()).resolves.toEqual(view);
  expect(h.stripe.routeCalls('POST /checkout/sessions')).toHaveLength(2);
});

it('never resends a create after the idempotency window, and closes the bill when Stripe refused it', async () => {
  const h = await setup();
  h.stripe.down.add('POST /checkout/sessions');
  await h.start();
  vi.setSystemTime(NOW + 25 * HOUR);
  await h.t.action(internal.pos.onlinePayments.retryCreate, { attemptKey: KEY });
  await h.check();
  expect(h.stripe.routeCalls('POST /checkout/sessions')).toHaveLength(1);
  expect(await h.attempt()).toMatchObject({ state: 'recovery' });
  await expect(h.owner.mutation(api.pos.onlinePayments.closeRecovery, { attemptKey: KEY, note: 'No session at Stripe' })).resolves.toEqual({ closed: true });
  expect((await h.order()).activeOnlineAttemptId).toBeUndefined();

  const refused = await setup();
  refused.stripe.replies.set('POST /checkout/sessions', { status: 400, body: { error: { type: 'invalid_request_error', message: 'Amount too large' } } });
  await expect(refused.start()).resolves.toMatchObject({ state: 'closed_unpaid', presentation: null });
  expect(await refused.attempt()).toMatchObject({ closedReason: 'provider_refused', providerResponse: { kind: 'refused', detail: 'Amount too large' } });
  expect((await refused.order()).activeOnlineAttemptId).toBeUndefined();
});

it('saves a webhook before acknowledging it, reads Stripe again when a read fails, posts once, and replays a second event for the capture', async () => {
  const h = await setup();
  await h.start();
  const intent = h.stripe.paySession('cs_test_1');
  const session = { ...h.stripe.object('cs_test_1') };
  expect(await deliver(h.t, 'checkout.session.completed', session, { secret: 'whsec_wrong' })).toBe(400);
  expect(await deliver(h.t, 'checkout.session.completed', session, { id: 'evt_paid' })).toBe(200);
  expect(await deliver(h.t, 'checkout.session.completed', session, { id: 'evt_paid' })).toBe(200);
  expect(await h.events()).toMatchObject([{ eventKey: 'evt_paid', state: 'pending', stage: 'read', attemptKey: KEY, providerObjectId: 'cs_test_1' }]);

  h.stripe.replies.set('GET /checkout/sessions/cs_test_1', { status: 500, body: { error: { type: 'api_error' } } });
  await h.drainEvents();
  expect(await h.events()).toMatchObject([{ state: 'pending', stage: 'read', tries: 1, outcome: 'read_unknown' }]);
  expect((await h.order()).status).toBe('draft');
  await h.drainEvents();
  expect(await h.events()).toMatchObject([{ state: 'confirmed', stage: 'post', outcome: 'settled' }]);
  expect(await h.order()).toMatchObject({ status: 'paid', paidBy: 'system:stripe', due: 0 });
  expect(await h.attempt()).toMatchObject({ state: 'captured', providerCaptureId: intent });

  // Stripe's charge event names only the PaymentIntent: it finds the attempt by its capture and replays.
  expect(await deliver(h.t, 'charge.succeeded', { id: 'ch_1', object: 'charge', payment_intent: intent }, { id: 'evt_charge' })).toBe(200);
  await h.drainEvents();
  expect((await h.events()).find(event => event.eventKey === 'evt_charge')).toMatchObject({ state: 'confirmed', outcome: 'settled_replay' });
  expect(await h.payments()).toMatchObject([{ method: 'card', amount: 60000, provider: { providerId: 'stripe', providerCaptureId: intent } }]);
  expect(await h.refunds()).toEqual([]);

  // Not ours: no order event, so the stay and service handlers take it.
  expect(await deliver(h.t, 'customer.created', { id: 'cus_1', object: 'customer' })).toBe(200);
  // Signed metadata naming an attempt we do not have never settles anything.
  expect(await deliver(h.t, 'checkout.session.completed', { ...session, metadata: { onlineAttemptKey: 'guest-attempt-unknown' } }, { id: 'evt_unknown' })).toBe(200);
  expect((await h.events()).map(event => [event.eventKey, event.state, event.outcome ?? null]))
    .toEqual([['evt_paid', 'confirmed', 'settled'], ['evt_charge', 'confirmed', 'settled_replay'], ['evt_unknown', 'failed', 'unknown_attempt']]);
});

it('keeps an embedded Thai QR that is processing at the hold\'s end locked, then posts the money and takes it as proof', async () => {
  const h = await setup({ embedded: true });
  const view = await h.start({ method: 'promptpay', mode: 'embedded' });
  expect(view).toMatchObject({ state: 'presented', presentation: { kind: 'qr', data: 'promptpay-qr-data', validUntil: NOW + HOUR } });
  const [create] = h.stripe.routeCalls('POST /payment_intents');
  const body = new URLSearchParams(create.body);
  expect([body.get('amount'), body.get('confirm'), body.get('payment_method_data[billing_details][email]'), create.key]).toEqual(['60000', 'true', 'owner@example.com', `order-attempt:${KEY}`]);
  const intent = (await h.attempt()).providerObjectId!;

  vi.setSystemTime(NOW + HOUR);
  h.stripe.object(intent).status = 'processing';
  await h.check();
  expect(h.stripe.routeCalls(`POST /payment_intents/${intent}/cancel`)).toHaveLength(0);
  expect(await h.attempt()).toMatchObject({ state: 'processing' });
  expect((await h.order()).activeOnlineAttemptId).toBeDefined();

  Object.assign(h.stripe.object(intent), { status: 'succeeded', amount_received: 60000 });
  await h.check();
  expect(await h.attempt()).toMatchObject({ state: 'captured', providerCaptureId: intent });
  expect(await h.order()).toMatchObject({ status: 'paid' });
  expect((await h.owner.query(api.settings.guestPayments.get, {})).readiness.embeddedPromptpay).toBe('trial');
  await expect(h.owner.mutation(api.pos.onlinePayments.confirmEmbeddedPromptPayProof, { paymentIntentId: 'pi_other' })).rejects.toThrow(/Pay a bill/);
  await h.owner.mutation(api.pos.onlinePayments.confirmEmbeddedPromptPayProof, { paymentIntentId: intent });
  expect((await h.owner.query(api.settings.guestPayments.get, {})).readiness.embeddedPromptpay).toBe('on');
});

it('cancels an open page at the hold\'s end and frees the bill', async () => {
  const h = await setup();
  await h.start();
  await h.check();
  expect(h.stripe.routeCalls('POST /checkout/sessions/cs_test_1/expire')).toHaveLength(0);
  vi.setSystemTime(NOW + HOUR);
  await h.check();
  const [expire] = h.stripe.routeCalls('POST /checkout/sessions/cs_test_1/expire');
  expect(expire.key).toBe(`order-attempt:${KEY}:cancel`);
  expect(await h.attempt()).toMatchObject({ state: 'closed_unpaid', closedReason: 'hold_ended' });
  expect((await h.order()).activeOnlineAttemptId).toBeUndefined();
});

it('sends a refund once per key: a lost reply is replayed with the same key inside the window, then read until it settles', async () => {
  const h = await setup();
  await h.start();
  h.stripe.paySession('cs_test_1', 59000);
  await deliver(h.t, 'checkout.session.completed', h.stripe.object('cs_test_1'));
  await h.drainEvents();
  const [refund] = await h.refunds();
  expect(refund).toMatchObject({ amountMinor: 59000, state: 'requested', reason: 'amount_mismatch' });
  expect(await h.order()).toMatchObject({ status: 'draft' });

  h.stripe.lost.add('POST /refunds');
  await h.drainRefund(refund._id);
  expect(await h.refunds()).toMatchObject([{ state: 'unknown', tries: 1 }]);
  await h.drainRefund(refund._id);
  const sent = h.stripe.routeCalls('POST /refunds');
  expect(sent.map(call => call.key)).toEqual([`refund:${refund.refundKey}`, `refund:${refund.refundKey}`]);
  expect(sent[1].body).toBe(sent[0].body);
  expect([...h.stripe.objects.values()].filter(object => object.object === 'refund')).toHaveLength(1);
  const [accepted] = await h.refunds();
  expect(accepted).toMatchObject({ state: 'accepted_by_provider', providerRefundId: expect.stringMatching(/^re_/) });
  expect((await h.owner.query(api.pos.onlinePayments.issues, {})).refundsWaiting).toMatchObject([{ refundId: refund._id, amountMinor: 59000 }]);

  h.stripe.object(accepted.providerRefundId!).status = 'succeeded';
  await h.drainRefund(refund._id);
  expect(await h.refunds()).toMatchObject([{ state: 'settled' }]);
  expect(h.stripe.routeCalls('POST /refunds')).toHaveLength(2);
  expect(h.stripe.routeCalls(`GET /refunds/${accepted.providerRefundId}`)).toHaveLength(1);

  // Without Stripe's refund id and past the window, a person checks it: never a second request.
  await h.t.run(async ctx => {
    const { _id, _creationTime, providerRefundId, ...fields } = (await ctx.db.get(refund._id))!;
    void _id; void _creationTime; void providerRefundId;
    await ctx.db.insert('onlineRefunds', { ...fields, refundKey: 'refund-late', state: 'unknown', createdAt: NOW - 25 * HOUR });
  });
  const late = (await h.refunds()).find(row => row.refundKey === 'refund-late')!;
  await h.drainRefund(late._id);
  expect((await h.refunds()).find(row => row.refundKey === 'refund-late')).toMatchObject({ state: 'manual_required' });
  expect(h.stripe.routeCalls('POST /refunds')).toHaveLength(2);
  await expect(h.owner.mutation(api.pos.onlinePayments.resolveRefund, { refundId: refund._id, note: 'Done' })).rejects.toThrow(/still working/);
  await expect(h.owner.mutation(api.pos.onlinePayments.resolveRefund, { refundId: late._id, note: 'Checked Stripe' })).resolves.toEqual({ resolved: true });
});

it('reports no gateway without Stripe keys and gives Stripe\'s capabilities per method and mode', async () => {
  await expect(stripeGateway()).resolves.toBeNull();
  vi.stubEnv('STRIPE_SECRET_KEY', 'sk_test_gateway');
  vi.stubEnv('STRIPE_WEBHOOK_SECRET', SECRET);
  const gateway = (await stripeGateway())!;
  expect(gateway.identity()).toMatchObject({ providerId: 'stripe', channel: 'web' });
  expect(gateway.capabilities().map(entry => [entry.method, entry.mode, entry.lookupByAttemptRef, entry.idempotencyWindowMs, entry.sessionExpiry !== null]))
    .toEqual([['card', 'hosted', false, 24 * HOUR, true], ['promptpay', 'hosted', false, 24 * HOUR, true], ['promptpay', 'embedded', false, 24 * HOUR, false]]);
});

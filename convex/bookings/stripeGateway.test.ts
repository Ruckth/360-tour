// @vitest-environment edge-runtime
import { convexTest } from 'convex-test';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { api, internal } from '../_generated/api';
import type { Id } from '../_generated/dataModel';
import schema from '../schema';
import { insertFixture } from '../testing/completeFixture.test-support';
import { asTestOwner, seedTestBranch } from '../testing/staff.test-support';
import { issueGuestPayGrant } from '../pos/guestPay';
import { stripeGateway } from './payments/stripeGateway';

// Guests are offered card here; who is offered it is guestCard.test.ts.
vi.mock('./payments/config', async original => ({ ...await original<typeof import('./payments/config')>(), cardOfferedTo: async () => true }));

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
  /** Runs once just before the route's next call reaches Stripe (the world moved on meanwhile). */
  const before = new Map<string, () => void>();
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
      if (intent.status !== 'requires_action' && intent.status !== 'requires_payment_method') return fail('This PaymentIntent cannot be canceled.');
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
    before.get(route)?.();
    before.delete(route);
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
    objects.set(intent, {
      id: intent, object: 'payment_intent', status: 'succeeded', amount_received: amount ?? session.amount_total, currency: session.currency, metadata: session.metadata,
    });
    Object.assign(session, { status: 'complete', payment_status: 'paid', payment_intent: intent, ...(amount ? { amount_total: amount } : {}) });
    return intent;
  };
  return { fetch, calls, objects, object, down, lost, replies, before, paySession, routeCalls: (route: string) => calls.filter(call => call.route === route) };
}

async function setup({ embedded = false } = {}) {
  vi.stubEnv('STRIPE_SECRET_KEY', 'sk_test_gateway');
  vi.stubEnv('STRIPE_WEBHOOK_SECRET', SECRET);
  vi.stubEnv('SITE_URL', 'https://example.com');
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
  /** Functions waiting in the scheduler, by name. */
  const scheduled = (name: string) => t.run(ctx => ctx.db.system.query('_scheduled_functions').collect())
    .then(rows => rows.filter(row => row.name.includes(name) && row.state.kind === 'pending'));
  const switches = (patch: { guestOrderPay?: boolean; stripeEmbeddedPromptPay?: boolean }) => t.run(async ctx => {
    const row = (await ctx.db.query('siteSettings').withIndex('by_key', q => q.eq('key', 'default')).unique())!;
    await ctx.db.patch(row._id, { guestPaymentConfig: { ...row.guestPaymentConfig!, ...patch } });
  });
  return { t, owner, orderId, stripe, start, attempt, order, events, refunds, payments, drainEvents, drainRefund, check, scheduled, switches };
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

it('asks a massage and its add-ons at their own prices, posts both, and gives one add-on row back alone', async () => {
  const h = await setup();
  const MASSAGE = 120050, STONES = 30025, ALL = 60000 + MASSAGE + STONES;
  const { customerId } = await h.order();
  const appointmentId = await h.t.run(async ctx => {
    const serviceId = await ctx.db.insert('services', { slug: 'massage', name: 'Massage', description: '', category: 'Wellness', durationMin: 60, bufferMin: 0, price: MASSAGE, currency: 'THB', staffIds: [], status: 'active', createdAt: 1, updatedAt: 1 });
    const staffId = await ctx.db.insert('staff', { name: 'Example Therapist', role: 'Therapist', color: '#abc', workingHours: [], breaks: [], status: 'active', createdAt: 1, updatedAt: 1 });
    const addOnId = await ctx.db.insert('serviceAddOns', { name: 'Hot stones', price: STONES, currency: 'THB', durationMin: 15, categories: ['Wellness'], serviceIds: [], status: 'active', createdAt: 1, updatedAt: 1 });
    return await insertFixture(ctx, 'appointments', {
      serviceId, staffId, start: NOW + HOUR, end: NOW + 2.25 * HOUR, blockedUntil: NOW + 2.25 * HOUR, guestName: 'Owner', guestPhone: '0800000000', price: MASSAGE, currency: 'THB',
      addOns: [{ addOnId, name: 'Hot stones', minutes: 15, price: STONES }], status: 'booked', paymentStatus: 'unpaid', source: 'admin', confirmationCode: 'VISIT', accessToken: 'visit', createdAt: 1, attendeeId: customerId,
    });
  });
  await h.owner.mutation(api.pos.commands.attach.attach, { orderId: h.orderId, appointmentId });
  await h.t.run(async ctx => {
    const row = (await ctx.db.query('siteSettings').withIndex('by_key', q => q.eq('key', 'default')).unique())!;
    await ctx.db.patch(row._id, { guestPaymentConfig: { ...row.guestPaymentConfig!, guestPayPages: true } });
  });
  const grant = (await h.t.run(ctx => issueGuestPayGrant(ctx, { orderId: h.orderId, saleOrigin: 'guest_web', source: GIFT, actor: 'system:test' })))!;
  const page = await h.t.query(api.pos.guestPay.view, { token: grant.token });
  if (page.state !== 'ok') throw new Error('expected a page');
  expect([page.dueMinor, page.lines.map(line => line.amountMinor)]).toEqual([ALL, [60000, MASSAGE, STONES]]);
  expect(page.lines[2].label).toBe('Hot stones');

  await expect(h.start()).resolves.toMatchObject({ state: 'presented', amountMinor: ALL });
  expect(new URLSearchParams(h.stripe.routeCalls('POST /checkout/sessions')[0].body).get('line_items[0][price_data][unit_amount]')).toBe(String(ALL));
  h.stripe.paySession('cs_test_1');
  expect(await deliver(h.t, 'checkout.session.completed', h.stripe.object('cs_test_1'))).toBe(200);
  await h.drainEvents();
  expect(await h.order()).toMatchObject({ status: 'paid', due: 0 });
  expect(await h.payments()).toMatchObject([{ method: 'card', amount: ALL }]);
  expect(await h.refunds()).toEqual([]);
  const visit = () => h.t.run(ctx => ctx.db.get(appointmentId));
  expect(await visit()).toMatchObject({ paymentStatus: 'paid', amountPaid: MASSAGE, addOnsBilled: STONES });

  const stones = (await h.owner.query(api.pos.orders.getOrder, { orderId: h.orderId }))!.lines.find(line => line.addOnAppointmentId)!;
  await h.owner.mutation(api.pos.commands.refundLine.refundLine, { orderId: h.orderId, lineId: stones._id, amount: STONES, currency: 'THB', method: 'card', reason: 'Stones were cold', idempotencyKey: 'stones-back-1' });
  expect(await visit()).toMatchObject({ paymentStatus: 'paid', amountPaid: MASSAGE, amountRefunded: 0, addOnsBilled: STONES, addOnsRefunded: STONES });
  // A late second event of the same payment changes nothing.
  expect(await deliver(h.t, 'checkout.session.completed', h.stripe.object('cs_test_1'))).toBe(200);
  await h.drainEvents();
  expect(await h.payments()).toHaveLength(1);
  expect(await visit()).toMatchObject({ addOnsRefunded: STONES });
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
  vi.stubEnv('SITE_URL', 'https://example.com');
  const gateway = (await stripeGateway())!;
  expect(gateway.identity()).toMatchObject({ providerId: 'stripe', channel: 'web' });
  expect(gateway.capabilities().map(entry => [entry.method, entry.mode, entry.lookupByAttemptRef, entry.idempotencyWindowMs, entry.sessionExpiry !== null]))
    .toEqual([['card', 'hosted', false, 24 * HOUR, true], ['promptpay', 'hosted', false, 24 * HOUR, true], ['promptpay', 'embedded', false, 24 * HOUR, false]]);
});

// --- W1b-2 round 2: regressions for the audit's findings ---

const MINUTE = 60_000;

it('scopes staff recovery, refunds and failed events to the branches they serve (MAJOR-1)', async () => {
  const h = await setup();
  const [branchA, branchB] = await h.t.run(async ctx => [await seedTestBranch(ctx, 'branch-a'), await seedTestBranch(ctx, 'branch-b')]);
  await h.t.run(ctx => ctx.db.patch(h.orderId, { stockBranchId: branchB }));
  h.stripe.down.add('POST /checkout/sessions');
  await h.start();
  vi.setSystemTime(NOW + 25 * HOUR);
  await h.check();
  const attempt = await h.attempt();
  expect(attempt).toMatchObject({ state: 'recovery', branchId: branchB });
  const refundId = await h.t.run(async ctx => {
    await ctx.db.insert('onlinePaymentEvents', {
      providerId: 'stripe', eventKey: 'evt_mismatch', attemptId: attempt._id, attemptKey: KEY, state: 'failed', stage: 'read', outcome: 'object_mismatch', tries: 0, receivedAt: Date.now(), updatedAt: Date.now(),
    });
    return await ctx.db.insert('onlineRefunds', {
      refundKey: 'refund-branch-b', orderId: h.orderId, attemptId: attempt._id, method: 'card', providerId: 'stripe', amountMinor: 100, currency: 'THB',
      reason: 'amount_mismatch', state: 'manual_required', createdAt: Date.now(), updatedAt: Date.now(),
    });
  });
  expect(await deliver(h.t, 'checkout.session.completed', { id: 'cs_other', object: 'checkout.session', metadata: { onlineAttemptKey: 'guest-attempt-unknown' } })).toBe(200);
  const cashier = async (email: string, branchIds: Id<'branches'>[]) => {
    await h.owner.mutation(api.auth.staffAccess.setGrant, { expectedGrant: null, email, role: 'cashier', branchIds });
    const as = h.t.withIdentity({ emailVerified: true, email, tokenIdentifier: email });
    await as.mutation(api.auth.staffAccess.claimInvite, {});
    return as;
  };
  const cashierA = await cashier('cashier-a@example.com', [branchA]);
  const cashierB = await cashier('cashier-b@example.com', [branchB]);

  expect(await cashierA.query(api.pos.onlinePayments.issues, {})).toMatchObject({ recovery: [], refundsNeedStaff: [], failedEvents: [] });
  const seenByB = await cashierB.query(api.pos.onlinePayments.issues, {});
  expect(seenByB).toMatchObject({ recovery: [{ attemptKey: KEY }], refundsNeedStaff: [{ refundId }] });
  // An event naming no attempt of ours belongs to no branch: company-wide staff only.
  expect(seenByB.failedEvents.map(event => event.outcome)).toEqual(['object_mismatch']);
  expect((await h.owner.query(api.pos.onlinePayments.issues, {})).failedEvents.map(event => event.outcome).sort()).toEqual(['object_mismatch', 'unknown_attempt']);

  await expect(cashierA.mutation(api.pos.onlinePayments.closeRecovery, { attemptKey: KEY, note: 'Checked Stripe' })).rejects.toThrow(/not found/);
  await expect(cashierA.mutation(api.pos.onlinePayments.resolveRefund, { refundId, note: 'Paid back in cash' })).rejects.toThrow(/not found/);
  expect(await h.attempt()).toMatchObject({ state: 'recovery' });
  await expect(cashierB.mutation(api.pos.onlinePayments.resolveRefund, { refundId, note: 'Paid back in cash' })).resolves.toEqual({ resolved: true });
  await expect(cashierB.mutation(api.pos.onlinePayments.closeRecovery, { attemptKey: KEY, note: 'Checked Stripe' })).resolves.toEqual({ closed: true });
});

it('takes the embedded Thai QR proof only from a capture on the current Stripe key (MAJOR-2)', async () => {
  const h = await setup({ embedded: true });
  await h.start({ method: 'promptpay', mode: 'embedded' });
  const intent = (await h.attempt()).providerObjectId!;
  Object.assign(h.stripe.object(intent), { status: 'succeeded', amount_received: 60000 });
  await h.check();
  expect(await h.attempt()).toMatchObject({ state: 'captured', providerCaptureId: intent });
  const readiness = async () => (await h.owner.query(api.settings.guestPayments.get, {})).readiness.embeddedPromptpay;
  const confirm = () => h.owner.mutation(api.pos.onlinePayments.confirmEmbeddedPromptPayProof, { paymentIntentId: intent });

  // Another Stripe key (a live key after a sandbox trial): the old capture proves nothing on it.
  vi.stubEnv('STRIPE_SECRET_KEY', 'sk_live_other');
  expect(await readiness()).toBe('trial');
  await expect(confirm()).rejects.toThrow(/on this Stripe key/);
  expect(await readiness()).toBe('trial');

  vi.stubEnv('STRIPE_SECRET_KEY', 'sk_test_gateway');
  await expect(confirm()).resolves.toEqual({ confirmed: true });
  expect(await readiness()).toBe('on');
});

it('adopts the object a signed processing event names when the create reply was lost, recovers the reply and watches it to capture (MAJOR-3)', async () => {
  const h = await setup({ embedded: true });
  h.stripe.lost.add('POST /payment_intents');
  await expect(h.start({ method: 'promptpay', mode: 'embedded' })).resolves.toMatchObject({ state: 'reserved', presentation: null });
  const [intent] = [...h.stripe.objects.keys()];
  h.stripe.object(intent).status = 'processing';
  expect(await deliver(h.t, 'payment_intent.processing', h.stripe.object(intent))).toBe(200);
  await h.drainEvents();
  // Never a blind processing attempt: it keeps the object it can be checked by (the hold's own check is still due, so no second watch starts).
  expect(await h.attempt()).toMatchObject({ state: 'processing', providerObjectId: intent, nextCheckAt: NOW + HOUR });

  // The create's own answer is still recovered with the same key; the payment stays processing.
  await h.t.action(internal.pos.onlinePayments.retryCreate, { attemptKey: KEY });
  expect(await h.attempt()).toMatchObject({ state: 'processing', providerObjectId: intent, providerResponse: { kind: 'created' }, presentation: { kind: 'qr' } });
  expect(h.stripe.routeCalls('POST /payment_intents')).toHaveLength(2);
  expect([...h.stripe.objects.keys()]).toEqual([intent]);

  Object.assign(h.stripe.object(intent), { status: 'succeeded', amount_received: 60000 });
  await h.check();
  expect(await h.attempt()).toMatchObject({ state: 'captured', providerCaptureId: intent });
  expect(await h.order()).toMatchObject({ status: 'paid' });
});

it('settles a hosted payment whose PaymentIntent event races the recovered session, without a false mismatch (MAJOR-3)', async () => {
  const h = await setup();
  h.stripe.lost.add('POST /checkout/sessions');
  await h.start();
  const intent = h.stripe.paySession('cs_test_1');
  // Stripe's PaymentIntent event names our attempt (payment_intent_data metadata) before the create reply is recovered.
  await deliver(h.t, 'payment_intent.succeeded', h.stripe.object(intent), { id: 'evt_pi' });
  const [event] = await h.events();
  // The drain reads the PaymentIntent the event named...
  expect(await h.t.query(internal.pos.onlinePayments.providerEventWork, { eventId: event._id })).toMatchObject({ providerObjectId: intent });
  const lookup = await (await stripeGateway())!.lookup({ providerObjectId: intent });
  // ...while the create retry saves the session as the attempt's own object.
  await h.t.action(internal.pos.onlinePayments.retryCreate, { attemptKey: KEY });
  expect(await h.attempt()).toMatchObject({ providerObjectId: 'cs_test_1', state: 'presented' });
  await expect(h.t.mutation(internal.pos.onlinePayments.saveEventRead, { eventId: event._id, lookup })).resolves.toBe(true);
  await h.t.mutation(internal.pos.onlinePayments.postProviderEvent, { eventId: event._id });
  expect(await h.events()).toMatchObject([{ state: 'confirmed', outcome: 'settled' }]);
  expect(await h.attempt()).toMatchObject({ state: 'captured', providerObjectId: 'cs_test_1', providerCaptureId: intent });
});

it('lets a recovered hosted session replace a PaymentIntent adopted from an earlier event, without a reference conflict (MAJOR-3)', async () => {
  const h = await setup();
  h.stripe.lost.add('POST /checkout/sessions');
  await h.start();
  const intent = 'pi_processing_1';
  h.stripe.objects.set(intent, { id: intent, object: 'payment_intent', status: 'processing', amount: 60000, currency: 'thb', metadata: { onlineAttemptKey: KEY } });
  await deliver(h.t, 'payment_intent.processing', h.stripe.object(intent));
  await h.drainEvents();
  expect(await h.attempt()).toMatchObject({ state: 'processing', providerObjectId: intent });

  await h.t.action(internal.pos.onlinePayments.retryCreate, { attemptKey: KEY });
  expect(await h.attempt()).toMatchObject({ state: 'processing', providerObjectId: 'cs_test_1', presentation: { kind: 'redirect' } });
  Object.assign(h.stripe.object(intent), { status: 'succeeded', amount_received: 60000 });
  Object.assign(h.stripe.object('cs_test_1'), { status: 'complete', payment_status: 'paid', payment_intent: intent });
  await h.check();
  expect(await h.attempt()).toMatchObject({ state: 'captured', providerObjectId: 'cs_test_1', providerCaptureId: intent });
});

it('sends a payment still processing a day past the hold to staff, checks it every 6 hours, and keeps it there (MAJOR-4)', async () => {
  const h = await setup({ embedded: true });
  await h.start({ method: 'promptpay', mode: 'embedded' });
  const intent = (await h.attempt()).providerObjectId!;
  h.stripe.object(intent).status = 'processing';
  vi.setSystemTime(NOW + HOUR);
  await h.check();
  expect(await h.attempt()).toMatchObject({ state: 'processing', nextCheckAt: NOW + HOUR + 15 * MINUTE });
  const late = NOW + 25 * HOUR;
  vi.setSystemTime(late);
  await h.check();
  expect(await h.attempt()).toMatchObject({ state: 'recovery', nextCheckAt: late + 6 * HOUR });
  expect((await h.owner.query(api.pos.onlinePayments.issues, {})).recovery).toMatchObject([{ attemptKey: KEY, state: 'recovery' }]);
  // A later processing event or check never takes it back from staff.
  expect(await deliver(h.t, 'payment_intent.processing', h.stripe.object(intent))).toBe(200);
  await h.drainEvents();
  await h.check();
  expect(await h.attempt()).toMatchObject({ state: 'recovery' });
  expect((await h.owner.query(api.pos.onlinePayments.issues, {})).recovery).toHaveLength(1);
});

it('starts a webhook refund once and never undoes an accepted refund on a racing unknown answer (MINOR-1)', async () => {
  const h = await setup();
  await h.start();
  h.stripe.paySession('cs_test_1', 59000);
  await deliver(h.t, 'checkout.session.completed', h.stripe.object('cs_test_1'));
  await h.drainEvents();
  const [refund] = await h.refunds();
  expect(refund).toMatchObject({ state: 'requested', reason: 'amount_mismatch' });
  expect(await h.scheduled('drainRefund')).toHaveLength(1);
  await h.drainRefund(refund._id);
  const [accepted] = await h.refunds();
  expect(accepted).toMatchObject({ state: 'accepted_by_provider', providerRefundId: expect.stringMatching(/^re_/) });
  // A second drain's late answer (Stripe's 409 for the same key in flight) arrives after the first.
  await h.t.mutation(internal.pos.onlinePayments.saveRefundOutcome, { refundId: refund._id, outcome: { kind: 'unknown' }, mayRequest: true });
  expect(await h.refunds()).toMatchObject([{ state: 'accepted_by_provider', providerRefundId: accepted.providerRefundId, nextCheckAt: NOW + 6 * HOUR }]);
  expect(h.stripe.routeCalls('POST /refunds')).toHaveLength(1);
});

it('treats a timeout, a rate limit or a proxy\'s error page as unknown, never as Stripe refusing (MINOR-2)', async () => {
  for (const reply of [
    { status: 408, body: { error: { type: 'invalid_request_error', message: 'Timeout' } } },
    { status: 403, body: {} },
    { status: 429, body: { error: { type: 'rate_limit_error' } } },
  ]) {
    const h = await setup();
    h.stripe.replies.set('POST /checkout/sessions', reply);
    await expect(h.start()).resolves.toMatchObject({ state: 'reserved' });
    expect(await h.attempt()).toMatchObject({ providerResponse: { kind: 'unknown' } });
    expect((await h.order()).activeOnlineAttemptId).toBeDefined();
  }
  const h = await setup();
  const gateway = (await stripeGateway())!;
  const refund = () => gateway.refund({ refundKey: 'refund-1', capture: { providerCaptureId: 'pi_1' }, amountMinor: 100, currency: 'THB' });
  h.stripe.replies.set('POST /refunds', { status: 408, body: {} });
  await expect(refund()).resolves.toEqual({ kind: 'unknown' });
  h.stripe.replies.set('POST /refunds', { status: 400, body: {} });
  await expect(refund()).resolves.toEqual({ kind: 'unknown' });
  h.stripe.replies.set('POST /refunds', { status: 400, body: { error: { type: 'invalid_request_error', message: 'Already refunded' } } });
  await expect(refund()).resolves.toEqual({ kind: 'failed' });
});

it('checks and cancels at once when a lost create reply is recovered after the hold ended (MINOR-3)', async () => {
  const h = await setup();
  h.stripe.lost.add('POST /checkout/sessions');
  await h.start();
  vi.setSystemTime(NOW + HOUR);
  const before = (await h.scheduled('checkAttempt')).length;
  // The hold's own check sends the create again (inside the window) and recovers the page.
  await h.check();
  expect(await h.attempt()).toMatchObject({ state: 'presented', providerObjectId: 'cs_test_1', nextCheckAt: NOW + HOUR });
  const due = await h.scheduled('checkAttempt');
  expect(due).toHaveLength(before + 1);
  expect(due[due.length - 1].scheduledTime).toBeLessThanOrEqual(NOW + HOUR);
  await h.check();
  expect(h.stripe.routeCalls('POST /checkout/sessions/cs_test_1/expire')).toHaveLength(1);
  expect(await h.attempt()).toMatchObject({ state: 'closed_unpaid', closedReason: 'hold_ended' });
});

it('cancels a failed embedded Thai QR at once so the guest can pay again (MINOR-4)', async () => {
  const h = await setup({ embedded: true });
  await h.start({ method: 'promptpay', mode: 'embedded' });
  const intent = (await h.attempt()).providerObjectId!;
  Object.assign(h.stripe.object(intent), { status: 'requires_payment_method', next_action: null, last_payment_error: { code: 'payment_intent_payment_attempt_failed' } });
  expect(await deliver(h.t, 'payment_intent.payment_failed', h.stripe.object(intent))).toBe(200);
  const before = (await h.scheduled('checkAttempt')).length;
  await h.drainEvents();
  expect(await h.events()).toMatchObject([{ state: 'confirmed', outcome: 'open_failed_try' }]);
  expect(await h.scheduled('checkAttempt')).toHaveLength(before + 1);
  await h.check();
  expect(h.stripe.routeCalls(`POST /payment_intents/${intent}/cancel`)).toHaveLength(1);
  expect(await h.attempt()).toMatchObject({ state: 'closed_unpaid', closedReason: 'payment_failed' });
  expect((await h.order()).activeOnlineAttemptId).toBeUndefined();
});

it('posts money taken while our hold-end cancel was on its way', async () => {
  const h = await setup();
  await h.start();
  vi.setSystemTime(NOW + HOUR);
  let intent = '';
  h.stripe.before.set('POST /checkout/sessions/cs_test_1/expire', () => { intent = h.stripe.paySession('cs_test_1'); });
  await h.check();
  expect(h.stripe.routeCalls('POST /checkout/sessions/cs_test_1/expire')).toHaveLength(1);
  expect(await h.attempt()).toMatchObject({ state: 'captured', providerCaptureId: intent });
  expect(await h.order()).toMatchObject({ status: 'paid' });
  expect(await h.refunds()).toEqual([]);
});

it('keeps draining events and refunds after the switches are turned off mid-payment, then leaves the paid-after-hold list once refunded', async () => {
  const h = await setup({ embedded: true });
  const view = await h.start({ method: 'promptpay', mode: 'embedded' });
  const intent = (await h.attempt()).providerObjectId!;
  await h.switches({ guestOrderPay: false, stripeEmbeddedPromptPay: false });
  expect((await h.owner.query(api.settings.guestPayments.get, {})).readiness.embeddedPromptpay).toBe('off');
  // A reload still shows the same QR; nothing new is sent.
  await expect(h.start({ method: 'promptpay', mode: 'embedded' })).resolves.toEqual(view);
  expect(h.stripe.routeCalls('POST /payment_intents')).toHaveLength(1);

  Object.assign(h.stripe.object(intent), { status: 'succeeded', amount_received: 59000 });
  await deliver(h.t, 'payment_intent.succeeded', h.stripe.object(intent));
  await h.drainEvents();
  expect(await h.attempt()).toMatchObject({ state: 'paid_after_hold' });
  const [refund] = await h.refunds();
  await h.drainRefund(refund._id);
  const [accepted] = await h.refunds();
  expect(accepted).toMatchObject({ state: 'accepted_by_provider' });
  expect((await h.owner.query(api.pos.onlinePayments.issues, {})).paidAfterHold).toMatchObject([{ attemptKey: KEY }]);
  h.stripe.object(accepted.providerRefundId!).status = 'succeeded';
  await h.drainRefund(refund._id);
  expect(await h.refunds()).toMatchObject([{ state: 'settled' }]);
  expect((await h.owner.query(api.pos.onlinePayments.issues, {})).paidAfterHold).toEqual([]);
});

it('never lets resolved refunds crowd unresolved ones out of staff\'s list (NIT-2)', async () => {
  const h = await setup();
  await h.start();
  const attempt = await h.attempt();
  await h.t.run(async ctx => {
    const row = { orderId: h.orderId, attemptId: attempt._id, method: 'card' as const, providerId: 'stripe', amountMinor: 100, currency: 'THB', reason: 'amount_mismatch' };
    await ctx.db.insert('onlineRefunds', { ...row, refundKey: 'refund-open', state: 'failed', createdAt: NOW - HOUR, updatedAt: NOW - HOUR });
    for (let i = 0; i < 60; i++) {
      await ctx.db.insert('onlineRefunds', { ...row, refundKey: `refund-done-${i}`, state: 'failed', resolution: { note: 'Paid back', by: 'owner@example.com', at: NOW }, createdAt: NOW, updatedAt: NOW + i });
    }
  });
  expect((await h.owner.query(api.pos.onlinePayments.issues, {})).refundsNeedStaff.map(row => row.refundId))
    .toEqual([(await h.refunds()).find(row => row.refundKey === 'refund-open')!._id]);
});

it('sweeps lost work in bounded batches, leases what it schedules and continues itself', async () => {
  const h = await setup();
  await h.start();
  const attempt = await h.attempt();
  await h.t.run(async ctx => {
    for (let i = 0; i < 26; i++) {
      await ctx.db.insert('onlinePaymentEvents', {
        providerId: 'stripe', eventKey: `evt_sweep_${i}`, attemptId: attempt._id, attemptKey: KEY, state: 'pending', stage: 'read', tries: 0, nextCheckAt: NOW - 1, receivedAt: NOW, updatedAt: NOW,
      });
    }
    await ctx.db.patch(attempt._id, { nextCheckAt: NOW - 1 });
    await ctx.db.insert('onlineRefunds', {
      refundKey: 'refund-sweep', orderId: h.orderId, attemptId: attempt._id, method: 'card', providerId: 'stripe', amountMinor: 100, currency: 'THB',
      reason: 'amount_mismatch', state: 'unknown', nextCheckAt: NOW - 1, createdAt: NOW, updatedAt: NOW,
    });
  });
  const sweep = () => h.t.mutation(internal.pos.onlinePayments.sweep, {});
  await expect(sweep()).resolves.toEqual({ scheduled: 27 });
  const lease = NOW + 5 * MINUTE;
  expect((await h.events()).filter(event => event.nextCheckAt === lease)).toHaveLength(25);
  expect(await h.attempt()).toMatchObject({ nextCheckAt: lease });
  expect(await h.refunds()).toMatchObject([{ nextCheckAt: lease }]);
  expect(await h.scheduled('drainProviderEvent')).toHaveLength(25);
  expect(await h.scheduled('drainRefund')).toHaveLength(1);
  expect(await h.scheduled('onlinePayments:sweep')).toHaveLength(1);
  // The continuation takes the rest and stops; leased work is not scheduled twice.
  await expect(sweep()).resolves.toEqual({ scheduled: 1 });
  expect(await h.scheduled('onlinePayments:sweep')).toHaveLength(1);
});

it('lists settlement lines for charges and refunds only, and refuses to cut a busy range short (NIT-4)', async () => {
  vi.stubEnv('STRIPE_SECRET_KEY', 'sk_test_gateway');
  vi.stubEnv('STRIPE_WEBHOOK_SECRET', SECRET);
  vi.stubEnv('SITE_URL', 'https://example.com');
  const page = (data: unknown[], hasMore: boolean) => new Response(JSON.stringify({ object: 'list', data, has_more: hasMore }), { status: 200 });
  const day = 1_765_000_000;
  const charge = {
    id: 'txn_1', type: 'charge', amount: 60000, fee: 2190, net: 57810, currency: 'thb', available_on: day,
    fee_details: [{ amount: 190, type: 'tax' }, { amount: 2000, type: 'stripe_fee' }], source: { id: 'ch_1', object: 'charge', payment_intent: 'pi_1', metadata: { onlineAttemptKey: KEY } },
  };
  const payout = { id: 'txn_2', type: 'payout', amount: -100, fee: 0, net: -100, currency: 'thb', available_on: day, source: { id: 'po_1', object: 'payout', payment_intent: 'pi_1' } };
  const refund = { id: 'txn_3', type: 'refund', amount: -60000, fee: 0, net: -60000, currency: 'thb', available_on: day, source: { id: 're_1', object: 'refund', payment_intent: 'pi_1' } };
  const fetch = vi.fn().mockResolvedValueOnce(page([charge, payout], true)).mockResolvedValueOnce(page([refund], false));
  vi.stubGlobal('fetch', fetch);
  const gateway = (await stripeGateway())!;
  await expect(gateway.listSettlements({ from: NOW - HOUR, to: NOW })).resolves.toEqual([
    { kind: 'charge', capture: { providerCaptureId: 'pi_1' }, grossMinor: 60000, feeMinor: 2190, feeTaxMinor: 190, netMinor: 57810, currency: 'THB', attemptKey: KEY, settledAt: day * 1000 },
    { kind: 'refund', capture: { providerCaptureId: 'pi_1' }, grossMinor: -60000, feeMinor: 0, feeTaxMinor: 0, netMinor: -60000, currency: 'THB', settledAt: day * 1000 },
  ]);
  expect(new URL(String(fetch.mock.calls[1][0])).searchParams.get('starting_after')).toBe('txn_2');

  vi.stubGlobal('fetch', vi.fn(async () => page([charge], true)));
  await expect(gateway.listSettlements({ from: NOW - HOUR, to: NOW })).rejects.toThrow(/shorter range/);
});

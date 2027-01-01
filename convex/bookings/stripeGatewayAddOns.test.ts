// @vitest-environment edge-runtime
import { convexTest } from 'convex-test';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { api, internal } from '../_generated/api';
import type { Id } from '../_generated/dataModel';
import schema from '../schema';
import { insertFixture } from '../testing/completeFixture.test-support';
import { asTestOwner, seedTestBranch } from '../testing/staff.test-support';

// Guests are offered card here; who is offered it is guestCard.test.ts.
vi.mock('./payments/config', async original => ({ ...await original<typeof import('./payments/config')>(), cardOfferedTo: async () => true }));

/**
 * A massage and its add-ons paid online are posted together or not at all: what the guest paid is on the bill once, or
 * goes back once and staff see it. Driven through the fake Stripe of stripeGateway.test.ts.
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


const MASSAGE = 120050, STONES = 30025, OIL = 9999;
async function spa(h: Setup, addOns: [string, number][] = [['Hot stones', STONES]], stayBooking = false) {
  const { customerId } = await h.order(); void stayBooking;
  return await h.t.run(async ctx => {
    const serviceId = await ctx.db.insert('services', { slug: 'massage', name: 'Massage', description: '', category: 'Wellness', durationMin: 60, bufferMin: 0, price: MASSAGE, currency: 'THB', staffIds: [], status: 'active', createdAt: 1, updatedAt: 1 });
    const staffId = await ctx.db.insert('staff', { name: 'T', role: 'T', color: '#abc', workingHours: [], breaks: [], status: 'active', createdAt: 1, updatedAt: 1 });
    const rows = [];
    for (const [name, price] of addOns) rows.push({ addOnId: await ctx.db.insert('serviceAddOns', { name, price, currency: 'THB', durationMin: 15, categories: ['Wellness'], serviceIds: [], status: 'active', createdAt: 1, updatedAt: 1 }), name, minutes: 15, price });
    return await insertFixture(ctx, 'appointments', { serviceId, staffId, start: NOW + HOUR, end: NOW + 2.25 * HOUR, blockedUntil: NOW + 2.25 * HOUR, guestName: 'Owner', guestPhone: '0800000000', price: MASSAGE, currency: 'THB', ...(rows.length ? { addOns: rows } : {}), status: 'booked', paymentStatus: 'unpaid', source: 'admin', confirmationCode: 'VISIT', accessToken: 'visit', createdAt: 1, attendeeId: customerId });
  });
}
const put = (h: Setup, appointmentId: Id<'appointments'>) => h.owner.mutation(api.pos.commands.attach.attach, { orderId: h.orderId, appointmentId });
const get = (h: Setup, id: Id<'appointments'>) => h.t.run(ctx => ctx.db.get(id)).then(row => row!);
const paid = async (h: Setup, amount?: number) => { h.stripe.paySession('cs_test_1', amount); expect(await deliver(h.t, 'checkout.session.completed', h.stripe.object('cs_test_1'))).toBe(200); await h.drainEvents(); };
/** The bill's truth: posted once and nothing to give back, or not posted, one refund of all of it, and staff see it. */
async function truth(h: Setup, amount: number) {
  const [order, payments, refunds, issues] = [await h.order(), await h.payments(), await h.refunds(), await h.owner.query(api.pos.onlinePayments.issues, {})];
  const posted = payments.reduce((sum, row) => sum + row.amount, 0), back = refunds.reduce((sum, row) => sum + row.amountMinor, 0);
  expect(posted + back).toBe(amount);
  return { status: order.status, posted, back, reason: refunds[0]?.reason, seen: JSON.stringify(issues).includes(h.orderId) };
}

it.each([['stones first', true], ['massage first', false]])('two massages with add-ons, rows %s, one event delivered three times', async (_, flip) => {
  vi.stubEnv('CUSTOMER_VISIT_ENABLED', 'true');
  const h = await setup(); await h.t.run(ctx => seedTestBranch(ctx)); const a = await spa(h, [['Hot stones', STONES], ['Oil', OIL]]), b = await spa(h);
  await put(h, a); await put(h, b);
  if (flip) await h.t.run(async ctx => { // the massage rows written again after their add-ons
    for (const line of await ctx.db.query('orderLines').collect()) if (line.appointmentId) { const { _id, _creationTime, ...row } = line; void _creationTime; await ctx.db.delete(_id); await ctx.db.insert('orderLines', row); }
  });
  const all = 60000 + 2 * MASSAGE + 2 * STONES + OIL;
  await expect(h.start()).resolves.toMatchObject({ amountMinor: all });
  h.stripe.paySession('cs_test_1');
  const object = h.stripe.object('cs_test_1');
  for (const id of ['evt_same', 'evt_same', 'evt_other']) expect(await deliver(h.t, 'checkout.session.completed', object, { id })).toBe(200);
  await h.drainEvents(); await h.check(); await h.drainEvents();
  expect(await truth(h, all)).toMatchObject({ status: 'paid', posted: all, back: 0 });
  expect(await get(h, a)).toMatchObject({ paymentStatus: 'paid', amountPaid: MASSAGE, addOnsBilled: STONES + OIL });
  expect(await get(h, b)).toMatchObject({ paymentStatus: 'paid', amountPaid: MASSAGE, addOnsBilled: STONES });
  const papers = (await h.t.run(ctx => ctx.db.query('receiptSnapshots').collect())).filter(p => p.kind === 'payment');
  expect(papers.map(p => [p.totals.total, p.lines.reduce((n, l) => n + l.amount, 0)])).toEqual([[all, all]]);
});

const changes: [string, (h: Setup, id: Id<'appointments'>) => Promise<unknown>][] = [
  ['add-on price', (h, id) => h.t.run(async ctx => { const v = (await ctx.db.get(id))!; await ctx.db.patch(id, { addOns: v.addOns!.map(a => ({ ...a, price: a.price + 100 })) }); })],
  ['add-on taken off', (h, id) => h.t.run(ctx => ctx.db.patch(id, { addOns: [] }))],
  ['add-on added', (h, id) => h.t.run(async ctx => { const v = (await ctx.db.get(id))!; const addOnId = await ctx.db.insert('serviceAddOns', { name: 'Late', price: 1, currency: 'THB', durationMin: 0, categories: ['Wellness'], serviceIds: [], status: 'active', createdAt: 1, updatedAt: 1 }); await ctx.db.patch(id, { addOns: [...v.addOns!, { addOnId, name: 'Late', minutes: 0, price: 1 }] }); })],
  ['visit cancelled', (h, id) => h.t.run(ctx => ctx.db.patch(id, { status: 'cancelled' }))],
  ['visit moved', (h, id) => h.t.run(async ctx => { const v = (await ctx.db.get(id))!; await ctx.db.patch(id, { start: v.start + HOUR, end: v.end + HOUR }); })],
  ['visit paid elsewhere', (h, id) => h.t.run(ctx => ctx.db.patch(id, { paymentStatus: 'paid', amountPaid: MASSAGE }))],
  ['add-on row gone', h => h.t.run(async ctx => { for (const l of await ctx.db.query('orderLines').collect()) if (l.addOnAppointmentId) await ctx.db.delete(l._id); })],
];
it.each(changes)('changed between paying and posting: %s', async (_, change) => {
  const h = await setup(), id = await spa(h); await put(h, id); await h.start();
  await change(h, id); await paid(h);
  const all = 60000 + MASSAGE + STONES, t = await truth(h, all);
  expect(t).toMatchObject({ status: 'draft', posted: 0, back: all, seen: true });
  expect((await get(h, id)).addOnsBilled).toBeUndefined();
  await deliver(h.t, 'checkout.session.completed', h.stripe.object('cs_test_1')); await h.drainEvents();
  expect(await h.refunds()).toHaveLength(1);
});

it('part payment is given back, never half posted', async () => {
  const h = await setup(), id = await spa(h); await put(h, id); await h.start(); await paid(h, 60000 + MASSAGE);
  const t = await truth(h, 60000 + MASSAGE); expect(t).toMatchObject({ status: 'draft', posted: 0, seen: true });
  expect((await get(h, id)).paymentStatus).toBe('unpaid');
});

it('no add-ons: posts as before', async () => {
  const h = await setup(), id = await spa(h, []); await put(h, id); await h.start(); await paid(h);
  expect(await truth(h, 60000 + MASSAGE)).toMatchObject({ status: 'paid', back: 0 });
  expect((await get(h, id)).addOnsBilled).toBeUndefined();
});

it('a discount on one add-on row: what the guest paid is what the visit holds', async () => {
  const h = await setup(), id = await spa(h, [['Hot stones', STONES], ['Oil', OIL]]); await put(h, id);
  const line = (await h.owner.query(api.pos.orders.getOrder, { orderId: h.orderId }))!.lines.find(l => l.name === 'Oil')!;
  await h.owner.mutation(api.pos.commands.updateLine.updateLine, { lineId: line._id, discount: { type: 'percent', value: 1333 } as never });
  const view = (await h.owner.query(api.pos.orders.getOrder, { orderId: h.orderId }))!, net = view.lines.find(l => l.name === 'Oil')!.net;
  await expect(h.start()).resolves.toMatchObject({ amountMinor: view.totals.due }); await paid(h);
  expect(await truth(h, view.totals.due)).toMatchObject({ status: 'paid', back: 0 });
  expect(await get(h, id)).toMatchObject({ amountPaid: MASSAGE, addOnsBilled: STONES + net });
});

it('money that arrives after the till took it: given back once, visit paid once', async () => {
  const h = await setup(), id = await spa(h); await put(h, id); await h.start(); await paid(h);
  const all = 60000 + MASSAGE + STONES;
  // a second capture of the same session (another PaymentIntent)
  h.stripe.paySession('cs_test_1'); await deliver(h.t, 'checkout.session.completed', h.stripe.object('cs_test_1')); await h.drainEvents();
  const payments = await h.payments(), refunds = await h.refunds();
  expect(payments).toHaveLength(1); expect(refunds).toMatchObject([{ reason: 'duplicate_capture', amountMinor: all }]);
  expect(await get(h, id)).toMatchObject({ amountPaid: MASSAGE, addOnsBilled: STONES });
});

it('late: the page paid after our hold ended still posts add-ons', async () => {
  const h = await setup(), id = await spa(h); await put(h, id); await h.start();
  vi.setSystemTime(NOW + 20 * 60_000); await paid(h);
  expect(await truth(h, 60000 + MASSAGE + STONES)).toMatchObject({ status: 'paid', back: 0 });
  expect((await get(h, id)).addOnsBilled).toBe(STONES);
});



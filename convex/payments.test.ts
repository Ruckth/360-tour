// @vitest-environment edge-runtime
import { asTestOwner } from './testing/staff.test-support';
import { convexTest } from 'convex-test';
import { afterEach, expect, it, vi } from 'vitest';
import { api, internal } from './_generated/api';
import schema from './schema';

// Guests are offered card here; who is offered it is guestCard.test.ts.
vi.mock('./bookings/payments/config', async original => ({ ...await original<typeof import('./bookings/payments/config')>(), cardOfferedTo: async () => true }));

const modules = import.meta.glob('./**/*.ts');

afterEach(() => { vi.unstubAllEnvs(); vi.unstubAllGlobals(); });

it('requires the booking token before creating a Stripe session', async () => {
  const t = convexTest(schema, modules);
  await t.run(async ctx => {
    await ctx.db.insert('properties', { slug: 'villa', name: 'Villa', tagline: '', description: '', pricePerNight: 10000, currency: 'THB', maxGuests: 2, bedrooms: 1, bathrooms: 1, area: 40, images: [], amenities: [], tourRoomIds: [], directDiscountPercent: 0, status: 'active' });
  });
  const { bookingId, accessToken } = await t.mutation(api.bookings.bookings.create, { propertySlug: 'villa', guestName: 'Guest', guestEmail: 'guest@example.com', guestPhone: '+66123456789', checkIn: new Date(Date.now() + 30 * 86_400_000).toISOString().slice(0, 10), checkOut: new Date(Date.now() + 32 * 86_400_000).toISOString().slice(0, 10), guests: 2 });
  vi.stubEnv('STRIPE_SECRET_KEY', 'sk_test_test');
  vi.stubEnv('SITE_URL', 'https://example.com');
  const fetchMock = vi.fn(async (_url: string, init?: RequestInit) => {
    const body = init?.body as URLSearchParams;
    expect(body.get('line_items[0][price_data][unit_amount]')).toBe('20000');
    return new Response(JSON.stringify({ id: 'cs_test_123', url: 'https://checkout.stripe.com/pay/test', expires_at: Math.floor(Date.now() / 1000) + 1800 }), { status: 200 });
  });
  vi.stubGlobal('fetch', fetchMock);
  await expect(t.action(api.bookings.payments.stripe.createCheckout, { bookingId, accessToken: 'wrong' })).rejects.toThrow('Booking access denied');
  expect(fetchMock).not.toHaveBeenCalled();
  const summary = await t.query(api.bookings.bookings.getById, { id: bookingId, accessToken });
  const acceptedTerms = { version: summary!.pendingTerms!.version, locale: 'en' };
  const result = await t.action(api.bookings.payments.stripe.createCheckout, { bookingId, accessToken, acceptedTerms });
  expect(await t.run(async ctx => (await ctx.db.get(bookingId))?.termsAcceptance?.via)).toBe('payment_link');
  expect(result.url).toBe('https://checkout.stripe.com/pay/test');
  expect(fetchMock).toHaveBeenCalledTimes(1);
  expect(await t.run(async ctx => (await ctx.db.query('availability').collect()).length)).toBe(2);
  expect(await t.action(api.bookings.payments.stripe.createCheckout, { bookingId, accessToken })).toEqual(result);
  expect(fetchMock).toHaveBeenCalledTimes(1);
  await t.run(async ctx => await ctx.db.patch(bookingId, { stripeCheckoutExpiresAt: Date.now() - 1, unpaidHoldExpiresAt: Date.now() - 1, createdAt: Date.now() - 31 * 60_000 }));
  await t.mutation(internal.bookings.payments.stripe.expireCheckout, { bookingId, sessionId: 'cs_test_123' });
  expect(await t.run(async ctx => (await ctx.db.query('availability').collect()).length)).toBe(0);
  expect(await t.run(async ctx => (await ctx.db.get(bookingId))?.status)).toBe('cancelled');
});

it('lets host-confirmed unpaid bookings pay online with an attempt idempotency key', async () => {
  const t = convexTest(schema, modules);
  const admin = await asTestOwner(t, { emailVerified: true, email: 'admin@example.com', tokenIdentifier: 'admin' });
  await t.run(async ctx => {
    await ctx.db.insert('properties', { slug: 'villa', name: 'Villa', tagline: '', description: '', pricePerNight: 10000, currency: 'THB', maxGuests: 2, bedrooms: 1, bathrooms: 1, area: 40, images: [], amenities: [], tourRoomIds: [], directDiscountPercent: 0, status: 'active' });
  });
  const bookingId = await admin.mutation(api.bookings.commands.createBooking.createBooking, { propertySlug: 'villa', guestName: 'Guest', guestPhone: '+66123456789', checkIn: new Date(Date.now() + 30 * 86_400_000).toISOString().slice(0, 10), checkOut: new Date(Date.now() + 32 * 86_400_000).toISOString().slice(0, 10), guests: 2, confirmed: true });
  // Older than the 24h guest expiry: admin bookings stay payable.
  await t.run(async ctx => await ctx.db.patch(bookingId, { createdAt: Date.now() - 2 * 86_400_000 }));
  const accessToken = (await t.run(async ctx => await ctx.db.get(bookingId)))!.accessToken!;
  vi.stubEnv('STRIPE_SECRET_KEY', 'sk_test_test');
  vi.stubEnv('SITE_URL', 'https://example.com');
  const fetchMock = vi.fn(async (_url: string, init?: RequestInit) => {
    expect((init?.headers as Record<string, string>)['Idempotency-Key']).toBe(`booking-${bookingId}-1`);
    return new Response(JSON.stringify({ id: 'cs_test_admin', url: 'https://checkout.stripe.com/pay/admin', expires_at: Math.floor(Date.now() / 1000) + 1800 }), { status: 200 });
  });
  vi.stubGlobal('fetch', fetchMock);
  expect((await t.action(api.bookings.payments.stripe.createCheckout, { bookingId, accessToken })).url).toBe('https://checkout.stripe.com/pay/admin');
  const amountTotal = 20000;
  await t.mutation(internal.bookings.payments.stripe.completeCheckout, { bookingId, sessionId: 'cs_test_admin', amountTotal, currency: 'thb', paymentIntentId: 'pi_admin' });
  expect(await t.run(async ctx => await ctx.db.get(bookingId))).toMatchObject({ status: 'confirmed', paymentStatus: 'paid', amountPaid: 20000 });
});

it.each([false, true])('renews an expired checkout for a %s admin booking without changing its quote', async (confirmed) => {
  vi.stubEnv('STRIPE_SECRET_KEY', 'sk_test_test');
  vi.stubEnv('SITE_URL', 'https://example.com');
  const t = convexTest(schema, modules);
  const admin = await asTestOwner(t, { emailVerified: true, email: 'admin@example.com', tokenIdentifier: 'admin' });
  await t.run(async ctx => {
    await ctx.db.insert('properties', { slug: 'villa', name: 'Villa', tagline: '', description: '', pricePerNight: 10000, currency: 'THB', maxGuests: 2, bedrooms: 1, bathrooms: 1, area: 40, images: [], amenities: [], tourRoomIds: [], directDiscountPercent: 0, status: 'active' });
  });
  const bookingId = await admin.mutation(api.bookings.commands.createBooking.createBooking, { propertySlug: 'villa', guestName: 'Guest', guestPhone: '+66123456789', checkIn: new Date(Date.now() + 30 * 86_400_000).toISOString().slice(0, 10), checkOut: new Date(Date.now() + 32 * 86_400_000).toISOString().slice(0, 10), guests: 2, confirmed });
  const accessToken = (await t.run(ctx => ctx.db.get(bookingId)))!.accessToken!;
  const requests: Array<{ key: string; body: string }> = [];
  vi.stubGlobal('fetch', vi.fn(async (_url: string, init?: RequestInit) => {
    requests.push({ key: (init?.headers as Record<string, string>)['Idempotency-Key'], body: String(init?.body) });
    const n = requests.length;
    return new Response(JSON.stringify({ id: `cs_${n}`, url: `https://checkout.stripe.com/${n}`, expires_at: Math.floor(Date.now() / 1000) + 1800 }), { status: 200 });
  }));
  expect((await t.action(api.bookings.payments.stripe.createCheckout, { bookingId, accessToken })).url).toContain('/1');
  // Staff only wrote it down: it has no time to pay by, so nothing ends it.
  expect((await t.run(ctx => ctx.db.get(bookingId)))?.unpaidHoldExpiresAt).toBeUndefined();
  await t.run(ctx => ctx.db.patch(bookingId, { stripeCheckoutExpiresAt: Date.now() - 1, createdAt: Date.now() - 31 * 60_000 }));
  await t.mutation(internal.bookings.payments.stripe.expireCheckout, { bookingId, sessionId: 'cs_1' });
  expect(await t.run(ctx => ctx.db.get(bookingId))).toMatchObject({ status: confirmed ? 'confirmed' : 'pending', paymentStatus: 'pending' });
  expect(await t.run(ctx => ctx.db.query('availability').collect())).toHaveLength(confirmed ? 2 : 0);
  const expiredBooking = (await t.run(ctx => ctx.db.get(bookingId)))!;
  expect(await t.query(api.bookings.calendar.availability.isAvailable, { propertyId: expiredBooking.propertyId, checkIn: expiredBooking.checkIn, checkOut: expiredBooking.checkOut })).toBe(!confirmed);
  expect((await t.action(api.bookings.payments.stripe.createCheckout, { bookingId, accessToken })).url).toContain('/2');
  expect(requests.map(r => r.key)).toEqual([`booking-${bookingId}-1`, `booking-${bookingId}-2`]);
  expect(new URLSearchParams(requests[0].body).get('line_items[0][price_data][unit_amount]')).toBe('20000');
  expect(new URLSearchParams(requests[1].body).get('line_items[0][price_data][unit_amount]')).toBe('20000');
});

it.each([['is let go once its time to pay is over', -1, 'cancelled', 0], ['is still held while there is time to pay', 20 * 60_000, 'pending', 2]] as const)('a stay staff hold until paid, whose pay page ended, %s', async (_name, left, status, nights) => {
  vi.stubEnv('STRIPE_SECRET_KEY', 'sk_test_test');
  vi.stubEnv('SITE_URL', 'https://example.com');
  const t = convexTest(schema, modules);
  const admin = await asTestOwner(t, { emailVerified: true, email: 'admin@example.com', tokenIdentifier: 'admin' });
  await t.run(ctx => ctx.db.insert('properties', { slug: 'villa', name: 'Villa', tagline: '', description: '', pricePerNight: 10000, currency: 'THB', maxGuests: 2, bedrooms: 1, bathrooms: 1, area: 40, images: [], amenities: [], tourRoomIds: [], directDiscountPercent: 0, status: 'active' }));
  const day = (days: number) => new Date(Date.now() + days * 86_400_000).toISOString().slice(0, 10);
  const bookingId = await admin.mutation(api.bookings.commands.createBooking.createBooking, { propertySlug: 'villa', guestName: 'Guest', guestPhone: '+66123456789', checkIn: day(30), checkOut: day(32), guests: 2, confirmed: false, holdUntilPaid: true });
  const accessToken = (await t.run(ctx => ctx.db.get(bookingId)))!.accessToken!;
  vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify({ id: 'cs_1', url: 'https://checkout.stripe.com/1', expires_at: Math.floor(Date.now() / 1000) + 1800 }), { status: 200 })));
  await t.action(api.bookings.payments.stripe.createCheckout, { bookingId, accessToken });
  await t.run(ctx => ctx.db.patch(bookingId, { stripeCheckoutExpiresAt: Date.now() - 1, unpaidHoldExpiresAt: Date.now() + left }));
  await t.mutation(internal.bookings.payments.stripe.expireCheckout, { bookingId, sessionId: 'cs_1' });
  expect((await t.run(ctx => ctx.db.get(bookingId)))?.status).toBe(status);
  expect(await t.run(ctx => ctx.db.query('availability').collect())).toHaveLength(nights);
});

it('refuses to attach a Stripe session after the quote or attempt changes', async () => {
  const t = convexTest(schema, modules);
  await t.run(ctx => ctx.db.insert('properties', { slug: 'villa', name: 'Villa', tagline: '', description: '', pricePerNight: 10000, currency: 'THB', maxGuests: 2, bedrooms: 1, bathrooms: 1, area: 40, images: [], amenities: [], tourRoomIds: [], directDiscountPercent: 0, status: 'active' }));
  const { bookingId, accessToken } = await t.mutation(api.bookings.bookings.create, { propertySlug: 'villa', guestName: 'Guest', guestEmail: 'guest@example.com', guestPhone: '+66123456789', checkIn: new Date(Date.now() + 30 * 86_400_000).toISOString().slice(0, 10), checkOut: new Date(Date.now() + 32 * 86_400_000).toISOString().slice(0, 10), guests: 2 });
  const { request } = await t.mutation(internal.bookings.payments.stripe.beginCheckout, { bookingId, accessToken, siteUrl: 'https://example.com' });
  if (!request) throw new Error('Expected checkout request');
  const save = () => t.mutation(internal.bookings.payments.stripe.saveCheckoutSession, { bookingId, accessToken, sessionId: 'cs_old', url: 'https://checkout.stripe.com/old', expiresAt: request.expiresAt, attempt: request.attempt, total: request.total, currency: request.currency, checkIn: request.checkIn, checkOut: request.checkOut });
  await t.run(ctx => ctx.db.patch(bookingId, { total: 25000 }));
  await expect(save()).rejects.toThrow('Booking changed during checkout');
  await t.run(ctx => ctx.db.patch(bookingId, { total: request.total, checkoutRequest: undefined }));
  await t.mutation(internal.bookings.payments.stripe.beginCheckout, { bookingId, accessToken, siteUrl: 'https://example.com' });
  await expect(save()).rejects.toThrow('Booking changed during checkout');
  expect((await t.run(ctx => ctx.db.get(bookingId)))?.stripeCheckoutSessionId).toBeUndefined();
});

it('retries one unfinished attempt with the same Stripe key and request body', async () => {
  vi.stubEnv('STRIPE_SECRET_KEY', 'sk_test_test');
  vi.stubEnv('SITE_URL', 'https://example.com');
  const t = convexTest(schema, modules);
  await t.run(ctx => ctx.db.insert('properties', { slug: 'villa', name: 'Villa', tagline: '', description: '', pricePerNight: 10000, currency: 'THB', maxGuests: 2, bedrooms: 1, bathrooms: 1, area: 40, images: [], amenities: [], tourRoomIds: [], directDiscountPercent: 0, status: 'active' }));
  const { bookingId, accessToken } = await t.mutation(api.bookings.bookings.create, { propertySlug: 'villa', guestName: 'Guest', guestEmail: 'guest@example.com', guestPhone: '+66123456789', checkIn: new Date(Date.now() + 30 * 86_400_000).toISOString().slice(0, 10), checkOut: new Date(Date.now() + 32 * 86_400_000).toISOString().slice(0, 10), guests: 2 });
  const calls: Array<{ key: string; body: string }> = [];
  vi.stubGlobal('fetch', vi.fn(async (_url: string, init?: RequestInit) => {
    calls.push({ key: (init?.headers as Record<string, string>)['Idempotency-Key'], body: String(init?.body) });
    if (calls.length === 1) throw new Error('Connection lost');
    return new Response(JSON.stringify({ id: 'cs_retry', url: 'https://checkout.stripe.com/retry', expires_at: Math.floor(Date.now() / 1000) + 1800 }), { status: 200 });
  }));
  await expect(t.action(api.bookings.payments.stripe.createCheckout, { bookingId, accessToken })).rejects.toThrow('Connection lost');
  expect((await t.action(api.bookings.payments.stripe.createCheckout, { bookingId, accessToken })).url).toContain('/retry');
  expect(calls).toHaveLength(2);
  expect(calls[1]).toEqual(calls[0]);
});

// ── W1a-2: Thai QR (PromptPay) and card on Stripe's hosted page ─────────────────────────────────

const STRIPE_VERSION = '2026-11-18.endive';
type StripeCall = { url: string; method: string; headers: Record<string, string>; body: URLSearchParams | null };

async function hostedSetup({ guestEmail = 'Owner@Example.com', switchOn = true } = {}) {
  vi.stubEnv('STRIPE_SECRET_KEY', 'sk_test_hosted');
  vi.stubEnv('STRIPE_WEBHOOK_SECRET', 'whsec_test_hosted');
  vi.stubEnv('SITE_URL', 'https://example.com');
  const t = convexTest(schema, modules);
  const owner = await asTestOwner(t, { emailVerified: true, email: 'owner@example.com', tokenIdentifier: 'owner' });
  await t.run(ctx => ctx.db.insert('properties', { slug: 'villa', name: 'Villa', tagline: '', description: '', pricePerNight: 10000, currency: 'THB', maxGuests: 2, bedrooms: 1, bathrooms: 1, area: 40, images: [], amenities: [], tourRoomIds: [], directDiscountPercent: 0, status: 'active' }));
  const { bookingId, accessToken } = await t.mutation(api.bookings.bookings.create, { propertySlug: 'villa', guestName: 'Guest', guestEmail, guestPhone: '+66123456789', checkIn: new Date(Date.now() + 30 * 86_400_000).toISOString().slice(0, 10), checkOut: new Date(Date.now() + 32 * 86_400_000).toISOString().slice(0, 10), guests: 2 });
  // The owner set a two-hour unpaid hold: Thai QR needs 32 minutes of it left.
  const holdEnd = Date.now() + 2 * 60 * 60_000;
  await t.run(ctx => ctx.db.patch(bookingId, { unpaidHoldExpiresAt: holdEnd }));
  if (switchOn) await owner.mutation(api.settings.guestPayments.update, { expectedRevision: 0, stripeHostedPromptPay: true });
  const calls: StripeCall[] = [];
  const replies: Array<(call: StripeCall) => Response | Promise<Response>> = [];
  vi.stubGlobal('fetch', vi.fn(async (url: string, init?: RequestInit) => {
    const call = { url, method: init?.method ?? 'GET', headers: { ...(init?.headers as Record<string, string>) }, body: (init?.body as URLSearchParams | undefined) ?? null };
    calls.push(call);
    const reply = replies.shift();
    if (!reply) throw new Error(`Unexpected Stripe call ${url}`);
    return await reply(call);
  }));
  const session = (id: string) => () => new Response(JSON.stringify({ id, url: `https://checkout.stripe.com/${id}`, expires_at: Math.floor(Date.now() / 1000) + 1800 }));
  const pay = (method?: 'card' | 'promptpay', locale?: string) => t.action(api.bookings.payments.stripe.createCheckout, { bookingId, accessToken, ...(method ? { method } : {}), ...(locale ? { locale } : {}) });
  const read = () => t.run(ctx => ctx.db.get(bookingId)).then(b => b!);
  return { t, owner, bookingId, accessToken, holdEnd, calls, replies, session, pay, read };
}

it('offers Thai QR only with its switch on, and only to the owner\'s own stay until the test is confirmed', async () => {
  const off = await hostedSetup({ switchOn: false });
  await expect(off.pay('promptpay')).rejects.toThrow('Thai QR is not available');
  expect(off.calls).toHaveLength(0);
  expect((await off.t.query(api.bookings.transferChecks.stayPayOptions, { bookingId: off.bookingId, accessToken: off.accessToken })).hosted)
    .toEqual({ card: true, promptpay: { offered: false, blocker: 'off' }, processing: false });
  expect((await off.owner.query(api.settings.guestPayments.get, {})).readiness).toMatchObject({ card: 'off', promptpay: 'off', newStayHoldMinutes: 30 });

  const guest = await hostedSetup({ guestEmail: 'guest@example.com' });
  expect((await guest.owner.query(api.settings.guestPayments.get, {})).readiness.promptpay).toBe('trial');
  await expect(guest.pay('promptpay')).rejects.toThrow('Thai QR is not available');

  const own = await hostedSetup();
  expect((await own.t.query(api.bookings.transferChecks.stayPayOptions, { bookingId: own.bookingId, accessToken: own.accessToken })).hosted.promptpay)
    .toEqual({ offered: true, blocker: null });
  // A Stripe account without its keys can't be switched on.
  vi.stubEnv('STRIPE_SECRET_KEY', '');
  const bare = convexTest(schema, modules);
  const bareOwner = await asTestOwner(bare, { emailVerified: true, email: 'owner@example.com', tokenIdentifier: 'owner' });
  await expect(bareOwner.mutation(api.settings.guestPayments.update, { expectedRevision: 0, stripeHostedPromptPay: true })).rejects.toThrow('Connect Stripe');
});

it('freezes Thai QR into the request, key and localized links, and never extends the date hold', async () => {
  const { pay, calls, replies, session, read, bookingId, holdEnd } = await hostedSetup();
  replies.push(session('cs_qr'));
  expect((await pay('promptpay', 'th')).url).toBe('https://checkout.stripe.com/cs_qr');
  const [create] = calls;
  expect(create.headers['Idempotency-Key']).toBe(`booking-${bookingId}-1-promptpay`);
  expect(create.headers['Stripe-Version']).toBe(STRIPE_VERSION);
  expect(Object.fromEntries(create.body!)).toMatchObject({
    'payment_method_types[0]': 'promptpay', locale: 'th', 'metadata[attempt]': '1', 'metadata[method]': 'promptpay',
    'line_items[0][price_data][unit_amount]': '20000', 'line_items[0][price_data][currency]': 'thb',
  });
  expect(create.body!.get('success_url')).toMatch(/^https:\/\/example\.com\/th\/booking\/success\?bookingId=/);
  expect(create.body!.get('cancel_url')).toMatch(/^https:\/\/example\.com\/th\/booking\/pay\?bookingId=/);
  // One hour, but never past the stay's own date hold.
  expect(Number(create.body!.get('expires_at')) * 1000).toBeLessThanOrEqual(Math.min(holdEnd, Date.now() + 60 * 60_000));
  expect(await read()).toMatchObject({ stripeCheckoutSessionId: 'cs_qr', stripeCheckoutMethod: 'promptpay' });
  // Reopening the same way to pay reuses the session; nothing new is created.
  expect((await pay('promptpay', 'th')).url).toBe('https://checkout.stripe.com/cs_qr');
  expect(calls).toHaveLength(1);
});

it('expires the open session at Stripe before another way to pay, and refuses when it already completed', async () => {
  const { pay, calls, replies, session, read, bookingId, t } = await hostedSetup();
  replies.push(session('cs_qr'));
  await pay('promptpay', 'en');
  replies.push(() => new Response(JSON.stringify({ id: 'cs_qr', status: 'expired' })), session('cs_card'));
  expect((await pay('card', 'en')).url).toBe('https://checkout.stripe.com/cs_card');
  expect(calls.slice(1).map(c => `${c.method} ${c.url}`)).toEqual([
    'POST https://api.stripe.com/v1/checkout/sessions/cs_qr/expire', 'POST https://api.stripe.com/v1/checkout/sessions',
  ]);
  expect(calls[2].headers['Idempotency-Key']).toBe(`booking-${bookingId}-2`);
  expect(calls[2].body!.get('payment_method_types[0]')).toBe('card');
  expect(await read()).toMatchObject({ stripeCheckoutSessionId: 'cs_card', stripeCheckoutMethod: 'card', status: 'pending' });
  const switched = await t.run(ctx => ctx.db.query('stripeCheckoutAttempts').withIndex('by_sessionId', q => q.eq('sessionId', 'cs_qr')).unique());
  expect(switched?.expiredRevision).toBeTypeOf('number');
  // The card page was already paid (or is being paid): Thai QR does not open over it.
  replies.push(() => new Response(JSON.stringify({ error: { message: 'not expirable' } }), { status: 400 }), () => new Response(JSON.stringify({ id: 'cs_card', status: 'complete' })));
  await expect(pay('promptpay')).rejects.toThrow('checking your payment');
  expect(await read()).toMatchObject({ stripeCheckoutSessionId: 'cs_card' });
});

it('retries a lost Thai QR create reply with the same key and body, and adopts money that arrives before the reply is saved', async () => {
  const { pay, calls, replies, session } = await hostedSetup();
  replies.push(() => { throw new Error('Connection lost'); }, session('cs_retry'));
  await expect(pay('promptpay')).rejects.toThrow('Connection lost');
  expect((await pay('promptpay')).url).toBe('https://checkout.stripe.com/cs_retry');
  expect(calls).toHaveLength(2);
  expect(calls[1].headers).toEqual(calls[0].headers);
  expect(String(calls[1].body)).toBe(String(calls[0].body));

  // The pinned version is frozen with the request: a deploy that moves the pin still replays the old one.
  const frozen = await hostedSetup();
  frozen.replies.push(() => { throw new Error('Connection lost'); }, frozen.session('cs_frozen'));
  await expect(frozen.pay('promptpay')).rejects.toThrow('Connection lost');
  expect((await frozen.read()).checkoutRequest?.apiVersion).toBe(STRIPE_VERSION);
  await frozen.t.run(async ctx => {
    const booking = (await ctx.db.get(frozen.bookingId))!;
    await ctx.db.patch(frozen.bookingId, { checkoutRequest: { ...booking.checkoutRequest!, apiVersion: '2026-01-28.clover' } });
  });
  await frozen.pay('promptpay');
  expect(frozen.calls.map(call => call.headers['Stripe-Version'])).toEqual([STRIPE_VERSION, '2026-01-28.clover']);
  expect(frozen.calls[1].headers['Idempotency-Key']).toBe(frozen.calls[0].headers['Idempotency-Key']);

  // A second stay: its reply is lost, and Stripe's signed payment arrives first.
  const other = await hostedSetup();
  const { request } = await other.t.mutation(internal.bookings.payments.stripe.beginCheckout, { bookingId: other.bookingId, accessToken: other.accessToken, siteUrl: 'https://example.com', method: 'promptpay' });
  if (!request) throw new Error('Expected a reserved request');
  const capture = { bookingId: other.bookingId, sessionId: 'cs_early', amountTotal: 20000, currency: 'thb', paymentIntentId: 'pi_early', methodTypes: ['promptpay'] };
  // Without our attempt in its metadata a session is not ours to adopt: staff review it.
  await other.t.mutation(internal.bookings.payments.stripe.receiveCheckout, { ...capture });
  expect(await other.t.run(ctx => ctx.db.query('stripeCaptureReviews').collect())).toMatchObject([{ sessionId: 'cs_early', reason: 'Checkout session mismatch' }]);
  await other.t.run(async ctx => { for (const row of await ctx.db.query('stripeCaptureReviews').collect()) await ctx.db.delete(row._id); });
  await other.t.mutation(internal.bookings.payments.stripe.receiveCheckout, { ...capture, attempt: request.attempt, event: { eventId: 'evt_early', type: 'checkout.session.completed', created: Math.floor(Date.now() / 1000), apiVersion: STRIPE_VERSION } });
  expect(await other.read()).toMatchObject({ status: 'confirmed', paymentStatus: 'paid', stripeCheckoutSessionId: 'cs_early' });
  expect(await other.t.run(ctx => ctx.db.query('bookingPayments').withIndex('by_providerPaymentIntentId', q => q.eq('providerPaymentIntentId', 'pi_early')).unique()))
    .toMatchObject({ amount: 20000, provider: 'stripe', tender: 'promptpay' });
  // The late reply then finds the session paid instead of failing the guest.
  expect(await other.t.mutation(internal.bookings.payments.stripe.saveCheckoutSession, {
    bookingId: other.bookingId, accessToken: other.accessToken, sessionId: 'cs_early', url: 'https://checkout.stripe.com/cs_early', expiresAt: request.expiresAt,
    attempt: request.attempt, total: request.total, currency: request.currency, checkIn: request.checkIn, checkOut: request.checkOut, method: 'promptpay',
  })).toBe('paid');
  // A redelivered event replays; another session's method never matches the attempt's.
  await other.t.mutation(internal.bookings.payments.stripe.receiveCheckout, { ...capture, attempt: request.attempt, event: { eventId: 'evt_early', type: 'checkout.session.completed', created: Math.floor(Date.now() / 1000) } });
  expect(await other.t.run(ctx => ctx.db.query('stayGatewayEvents').collect())).toMatchObject([{ eventId: 'evt_early', kind: 'captured', tender: 'promptpay', apiVersion: STRIPE_VERSION }]);
});

it('confirms a stay from its signed session through the shared webhook, and never from a session that names a guest bill payment', async () => {
  const { t, pay, replies, session, read, bookingId } = await hostedSetup();
  replies.push(session('cs_stay_webhook'));
  await pay();
  const booking = await read();
  const signed = async (id: string, object: Record<string, unknown>) => {
    const timestamp = Math.floor(Date.now() / 1000);
    const body = JSON.stringify({ id, created: timestamp, type: 'checkout.session.completed', api_version: STRIPE_VERSION, data: { object } });
    const encoder = new TextEncoder();
    const key = await crypto.subtle.importKey('raw', encoder.encode('whsec_test_hosted'), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
    const signature = Array.from(new Uint8Array(await crypto.subtle.sign('HMAC', key, encoder.encode(`${timestamp}.${body}`))), n => n.toString(16).padStart(2, '0')).join('');
    return (await t.fetch('/stripe/webhook', { method: 'POST', headers: { 'stripe-signature': `t=${timestamp},v1=${signature}` }, body })).status;
  };
  const paid = {
    id: 'cs_stay_webhook', object: 'checkout.session', client_reference_id: bookingId, amount_total: booking.stripeCheckoutAmount, currency: 'thb', payment_intent: 'pi_stay_webhook',
    payment_method_types: ['card'], payment_status: 'paid', metadata: { bookingId, attempt: String(booking.checkoutAttempt), method: 'card' },
  };
  // Our online-attempt metadata sends an event to the bill path; an attempt we do not have never settles the stay.
  expect(await signed('evt_bill', { ...paid, metadata: { ...paid.metadata, onlineAttemptKey: 'guest-attempt-unknown' } })).toBe(200);
  expect(await read()).toMatchObject({ paymentStatus: 'pending' });
  expect(await t.run(ctx => ctx.db.query('onlinePaymentEvents').collect())).toMatchObject([{ eventKey: 'evt_bill', state: 'failed', outcome: 'unknown_attempt' }]);
  expect(await signed('evt_stay', paid)).toBe(200);
  expect(await read()).toMatchObject({ status: 'confirmed', paymentStatus: 'paid' });
  expect(await t.run(ctx => ctx.db.query('onlinePaymentEvents').collect())).toHaveLength(1);
});

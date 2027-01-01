// @vitest-environment edge-runtime
import { convexTest } from 'convex-test';
import { afterEach, expect, it, vi } from 'vitest';
import { api, internal } from './_generated/api';
import type { Doc, Id } from './_generated/dataModel';
import { buildPrompt } from './concierge/prompt';
import schema from './schema';
import { asTestOwner } from './testing/staff.test-support';

/** 355: "Offer card to guests": off until switched on, the owner's own trial first, and never a test card on the live site. */

const modules = import.meta.glob('./**/*.ts');
const SECRET = 'whsec_guest_card';
const LIVE = 'https://stay.resort-site.net';
afterEach(() => { vi.unstubAllEnvs(); vi.unstubAllGlobals(); });

type Stay = { bookingId: Id<'bookings'>; accessToken: string };

async function setup({ key = 'sk_test_card', site = 'https://example.com' } = {}) {
  vi.stubEnv('STRIPE_SECRET_KEY', key);
  vi.stubEnv('STRIPE_WEBHOOK_SECRET', SECRET);
  vi.stubEnv('SITE_URL', site);
  const t = convexTest(schema, modules);
  const owner = await asTestOwner(t, { emailVerified: true, email: 'owner@example.com', tokenIdentifier: 'owner' });
  await t.run(ctx => ctx.db.insert('properties', { slug: 'villa', name: 'Villa', tagline: '', description: '', pricePerNight: 10000, currency: 'THB', maxGuests: 2, bedrooms: 1, bathrooms: 1, area: 40, images: [], amenities: [], tourRoomIds: [], directDiscountPercent: 0, status: 'active' }));
  let count = 0;
  const stay = async (guestEmail: string): Promise<Stay> => {
    const day = (offset: number) => new Date(Date.now() + offset * 86_400_000).toISOString().slice(0, 10);
    const from = 30 + 5 * count++;
    return await t.mutation(api.bookings.bookings.create, { propertySlug: 'villa', guestName: 'Guest', guestEmail, guestPhone: `+6612345678${count}`, checkIn: day(from), checkOut: day(from + 2), guests: 2 });
  };
  const stripe = vi.fn(async () => new Response(JSON.stringify({ id: 'cs_card', url: 'https://checkout.stripe.com/cs_card', expires_at: Math.floor(Date.now() / 1000) + 1800 })));
  vi.stubGlobal('fetch', stripe);
  const settings = () => owner.query(api.settings.guestPayments.get, {});
  const save = async (change: { stripeHostedCard?: boolean; confirmCardProof?: true; stripeHostedPromptPay?: boolean }) =>
    owner.mutation(api.settings.guestPayments.update, { expectedRevision: (await settings()).revision, ...change });
  const pay = (s: Stay) => t.action(api.bookings.payments.stripe.createCheckout, { bookingId: s.bookingId, accessToken: s.accessToken });
  const offered = async (s: Stay) => (await t.query(api.bookings.transferChecks.stayPayOptions, { bookingId: s.bookingId, accessToken: s.accessToken })).hosted.card;
  const listed = async () => (await t.query(api.settings.guestPayments.publicSwitches, {})).paymentMethods.includes('card');
  /** What the chat is told about paying. */
  const told = async () => String(buildPrompt({ userMessage: 'How can I pay?', channel: 'web', locale: 'en' }, { channel: 'web' } as Doc<'conversations'>, [],
    await t.query(internal.settings.settings.effective, {}), [], Date.now())[0].content);
  const read = (s: Stay) => t.run(ctx => ctx.db.get(s.bookingId)).then(row => row!);
  let sequence = 0;
  const deliver = async (type: string, object: unknown, livemode?: boolean) => {
    const at = Math.floor(Date.now() / 1000);
    const body = JSON.stringify({ id: `evt_card_${++sequence}`, created: at, type, ...(livemode === undefined ? {} : { livemode }), data: { object } });
    const secret = await crypto.subtle.importKey('raw', new TextEncoder().encode(SECRET), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
    const mac = await crypto.subtle.sign('HMAC', secret, new TextEncoder().encode(`${at}.${body}`));
    const v1 = Array.from(new Uint8Array(mac), byte => byte.toString(16).padStart(2, '0')).join('');
    return (await t.fetch('/stripe/webhook', { method: 'POST', body, headers: { 'stripe-signature': `t=${at},v1=${v1}` } })).status;
  };
  const paid = (s: Stay, amount: number) => ({ id: 'cs_card', client_reference_id: s.bookingId, payment_status: 'paid', amount_total: amount, currency: 'thb', payment_intent: 'pi_card', payment_method_types: ['card'], metadata: { bookingId: s.bookingId, attempt: '1', method: 'card' } });
  const refunded = (amount: number, part = amount) => ({ id: 'ch_card', payment_intent: 'pi_card', currency: 'thb', amount, amount_refunded: part, refunds: { data: [] } });
  return { t, owner, stay, stripe, settings, save, pay, offered, listed, told, read, deliver, paid, refunded };
}

it('offers no guest a card until the owner switches it on, and the server refuses one started anyway', async () => {
  const h = await setup();
  const guest = await h.stay('guest@example.com');
  expect((await h.settings()).readiness.card).toBe('off');
  expect(await h.offered(guest)).toBe(false);
  expect(await h.listed()).toBe(false);
  expect(await h.told()).toContain('Online card payment is not offered now');
  expect(await h.told()).not.toContain('starting card payment');
  await expect(h.pay(guest)).rejects.toMatchObject({ data: { code: 'card_unavailable' } });
  expect(h.stripe).not.toHaveBeenCalled();
});

it('starts with a trial on the owner’s own stay, and opens to guests after a paid and fully refunded card', async () => {
  const h = await setup();
  await h.save({ stripeHostedCard: true });
  expect((await h.settings()).readiness.card).toBe('trial');
  const guest = await h.stay('guest@example.com');
  const mine = await h.stay('Owner@Example.com');
  expect([await h.offered(guest), await h.offered(mine), await h.listed()]).toEqual([false, true, false]);
  expect(await h.told()).toContain('Online card payment is not offered now');
  expect(await h.told()).not.toContain('starting card payment');
  await expect(h.pay(guest)).rejects.toMatchObject({ data: { code: 'card_unavailable' } });
  await expect(h.save({ confirmCardProof: true })).rejects.toThrow('card test payment');

  await h.pay(mine);
  const amount = (await h.read(mine)).stripeCheckoutAmount!;
  expect(await h.deliver('checkout.session.completed', h.paid(mine, amount))).toBe(200);
  expect((await h.read(mine)).paymentStatus).toBe('paid');
  // Part of the money back proves nothing yet.
  expect(await h.deliver('charge.refunded', h.refunded(amount, 1000))).toBe(200);
  expect((await h.settings()).readiness.cardProof).toBeNull();
  expect(await h.deliver('charge.refunded', h.refunded(amount))).toBe(200);
  expect((await h.settings()).readiness.cardProof).toMatchObject({ paymentIntentId: 'pi_card', amountMinor: amount, confirmedAt: null });
  expect(await h.offered(guest)).toBe(false);

  await h.save({ confirmCardProof: true });
  expect((await h.settings()).readiness.card).toBe('on');
  expect([await h.offered(guest), await h.listed()]).toEqual([true, true]);
  expect(await h.told()).toContain('starting card payment keeps them held');
  expect(await h.told()).not.toContain('not offered now');
  await h.pay(guest);

  // Off stops new ones at once; on again needs no second test on the same key.
  await h.save({ stripeHostedCard: false });
  expect(await h.offered(guest)).toBe(false);
  await h.save({ stripeHostedCard: true });
  expect(await h.offered(guest)).toBe(true);
  // Another Stripe key needs its own test.
  vi.stubEnv('STRIPE_SECRET_KEY', 'sk_test_other');
  expect(await h.offered(guest)).toBe(false);
});

it('never lets a test key take a card or Thai QR on the live site, not even with the owner’s email', async () => {
  const h = await setup();
  await h.save({ stripeHostedCard: true, stripeHostedPromptPay: true });
  const mine = await h.stay('owner@example.com');
  expect(await h.offered(mine)).toBe(true);
  expect((await h.settings()).readiness.testMode).toBe('works_here');
  vi.stubEnv('SITE_URL', LIVE);
  expect((await h.settings()).readiness).toMatchObject({ card: 'needs_stripe', promptpay: 'needs_stripe', testMode: 'refused' });
  const options = await h.t.query(api.bookings.transferChecks.stayPayOptions, mine);
  expect(options.hosted).toMatchObject({ card: false, promptpay: { offered: false } });
  await expect(h.pay(mine)).rejects.toMatchObject({ data: { code: 'card_unavailable' } });
  expect(h.stripe).not.toHaveBeenCalled();
  // No secret, or part of one, reaches the page.
  expect(JSON.stringify(await h.settings())).not.toMatch(/sk_|whsec/);
});

it('marks no stay paid when a signed test payment reaches the live site', async () => {
  const h = await setup();
  await h.save({ stripeHostedCard: true });
  const mine = await h.stay('owner@example.com');
  await h.pay(mine);
  const amount = (await h.read(mine)).stripeCheckoutAmount!;
  vi.stubEnv('SITE_URL', LIVE);
  // Stripe hears "ok", so it stops sending it.
  expect(await h.deliver('checkout.session.completed', h.paid(mine, amount), false)).toBe(200);
  expect((await h.read(mine)).paymentStatus).toBe('pending');
  expect(await h.t.run(ctx => ctx.db.query('bookingPayments').collect())).toEqual([]);
  // Real money still counts.
  expect(await h.deliver('checkout.session.completed', h.paid(mine, amount), true)).toBe(200);
  expect((await h.read(mine)).paymentStatus).toBe('paid');
});

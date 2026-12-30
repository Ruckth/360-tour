// @vitest-environment edge-runtime
import { asTestOwner, seedTestBranch } from './testing/staff.test-support';
import { convexTest } from 'convex-test';
import { afterEach, expect, it, vi } from 'vitest';
import { api, internal } from './_generated/api';
import type { Id } from './_generated/dataModel';
import schema from './schema';

// Guests are offered card here; who is offered it is guestCard.test.ts.
vi.mock('./bookings/payments/config', async original => ({ ...await original<typeof import('./bookings/payments/config')>(), cardOfferedTo: async () => true }));

/**
 * W1a-2 Thai QR on Stripe's page, through signed webhook deliveries: the switch's trial and proof,
 * the webhook version it was proven with, late and out-of-order events, and refunds that come back.
 */

const modules = import.meta.glob('./**/*.ts');
const SECRET = 'whsec_hosted_pay';
/** The site's webhook endpoint keeps its own version; Thai QR never asks to change it. */
const ENDPOINT_VERSION = '2025-06-30.basil';
const HOUR = 60 * 60_000;

afterEach(() => { vi.unstubAllEnvs(); vi.unstubAllGlobals(); vi.restoreAllMocks(); });

type Stay = { bookingId: Id<'bookings'>; accessToken: string };

async function setup({ switchOn = true } = {}) {
  vi.stubEnv('STRIPE_SECRET_KEY', 'sk_test_hosted');
  vi.stubEnv('STRIPE_WEBHOOK_SECRET', SECRET);
  vi.stubEnv('SITE_URL', 'https://example.com');
  const t = convexTest(schema, modules);
  const owner = await asTestOwner(t, { emailVerified: true, email: 'owner@example.com', tokenIdentifier: 'owner' });
  await t.run(ctx => ctx.db.insert('properties', { slug: 'villa', name: 'Villa', tagline: '', description: '', pricePerNight: 10000, currency: 'THB', maxGuests: 2, bedrooms: 1, bathrooms: 1, area: 40, images: [], amenities: [], tourRoomIds: [], directDiscountPercent: 0, status: 'active' }));
  let stays = 0;
  /** A guest stay with a two-hour unpaid hold (Thai QR needs 32 minutes of it left). */
  const stay = async (guestEmail: string): Promise<Stay> => {
    const from = 30 + 5 * stays++;
    const day = (offset: number) => new Date(Date.now() + offset * 86_400_000).toISOString().slice(0, 10);
    const created = await t.mutation(api.bookings.bookings.create, { propertySlug: 'villa', guestName: 'Guest', guestEmail, guestPhone: `+6612345678${stays}`, checkIn: day(from), checkOut: day(from + 2), guests: 2 });
    await t.run(ctx => ctx.db.patch(created.bookingId, { unpaidHoldExpiresAt: Date.now() + 2 * HOUR }));
    return created;
  };
  if (switchOn) await owner.mutation(api.settings.guestPayments.update, { expectedRevision: 0, stripeHostedPromptPay: true });
  let nextSession = 'cs_unused';
  vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify({ id: nextSession, url: `https://checkout.stripe.com/${nextSession}`, expires_at: Math.floor(Date.now() / 1000) + 1800 }))));
  const read = (s: Stay) => t.run(ctx => ctx.db.get(s.bookingId)).then(b => b!);
  /** Opens Thai QR on Stripe's page and returns the session Stripe would send back. */
  const payQr = async (s: Stay, sessionId: string, paymentIntentId: string) => {
    nextSession = sessionId;
    await t.action(api.bookings.payments.stripe.createCheckout, { ...s, method: 'promptpay' });
    const booking = await read(s);
    return {
      id: sessionId, client_reference_id: s.bookingId, amount_total: booking.stripeCheckoutAmount!, currency: 'thb', payment_intent: paymentIntentId,
      payment_method_types: ['promptpay'], metadata: { bookingId: s.bookingId, attempt: String(booking.checkoutAttempt), method: 'promptpay' },
    };
  };
  /** Opens card checkout on Stripe's page and returns the paid session Stripe would send back. */
  const payCard = async (s: Stay, sessionId: string, paymentIntentId: string) => {
    nextSession = sessionId;
    await t.action(api.bookings.payments.stripe.createCheckout, s);
    const booking = await read(s);
    return {
      id: sessionId, client_reference_id: s.bookingId, amount_total: booking.stripeCheckoutAmount!, currency: 'thb', payment_intent: paymentIntentId,
      payment_method_types: ['card'], metadata: { bookingId: s.bookingId, attempt: String(booking.checkoutAttempt), method: 'card' }, payment_status: 'paid',
    };
  };
  const settings = () => owner.query(api.settings.guestPayments.get, {});
  const confirm = async () => owner.mutation(api.settings.guestPayments.update, { expectedRevision: (await settings()).revision, confirmPromptPayProof: true });
  const setSwitch = async (on: boolean) => owner.mutation(api.settings.guestPayments.update, { expectedRevision: (await settings()).revision, stripeHostedPromptPay: on });
  const offered = async (s: Stay) => (await t.query(api.bookings.transferChecks.stayPayOptions, s)).hosted.promptpay;
  const issues = () => owner.query(api.bookings.payments.stripe.hostedPaymentIssues, {});
  const rows = () => t.run(ctx => ctx.db.query('stayGatewayEvents').collect());
  return { t, owner, stay, read, payQr, payCard, settings, confirm, setSwitch, offered, issues, rows };
}

let sequence = 0;
function event(type: string, object: unknown, { version = ENDPOINT_VERSION, created = Math.floor(Date.now() / 1000) } = {}) {
  return { id: `evt_hosted_${++sequence}`, created, type, api_version: version, data: { object } };
}

async function deliver(t: ReturnType<typeof convexTest>, body: unknown) {
  const timestamp = Math.floor(Date.now() / 1000);
  const payload = JSON.stringify(body), encoder = new TextEncoder();
  const key = await crypto.subtle.importKey('raw', encoder.encode(SECRET), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  const bytes = new Uint8Array(await crypto.subtle.sign('HMAC', key, encoder.encode(`${timestamp}.${payload}`)));
  const signature = Array.from(bytes, byte => byte.toString(16).padStart(2, '0')).join('');
  const response = await t.fetch('/stripe/webhook', { method: 'POST', body: payload, headers: { 'stripe-signature': `t=${timestamp},v1=${signature}` } });
  return response.status;
}

const refund = (id: string, paymentIntentId: string, chargeId: string, amount: number, status: string) =>
  ({ id, object: 'refund', payment_intent: paymentIntentId, charge: chargeId, amount, currency: 'thb', status });

it('proves Thai QR only from the owner\'s own payment refunded in full, and opens it to every guest once confirmed', async () => {
  const h = await setup();
  const mine = await h.stay('Owner@Example.com');
  const stranger = await h.stay('guest@example.com');
  await expect(h.confirm()).rejects.toThrow('refund it in full first');
  expect(await h.offered(stranger)).toEqual({ offered: false, blocker: 'off' });

  const session = await h.payQr(mine, 'cs_trial', 'pi_trial');
  const total = session.amount_total;
  expect(await deliver(h.t, event('checkout.session.completed', { ...session, payment_status: 'paid' }))).toBe(200);
  expect(await h.read(mine)).toMatchObject({ paymentStatus: 'paid', amountPaid: total });
  // PromptPay ids in Stripe's local-method form; a partial refund is no proof.
  expect(await deliver(h.t, event('refund.updated', refund('pyr_half1', 'pi_trial', 'py_trial', total / 2, 'succeeded')))).toBe(200);
  expect((await h.settings()).readiness).toMatchObject({ promptpay: 'trial', promptPayProof: null });
  expect((await h.read(mine)).amountRefunded).toBe(total / 2);
  expect(await deliver(h.t, event('refund.updated', refund('pyr_half2', 'pi_trial', 'py_trial', total / 2, 'succeeded')))).toBe(200);
  expect((await h.read(mine)).amountRefunded).toBe(total);
  const ledger = await h.t.run(ctx => ctx.db.query('bookingRefunds').collect());
  expect(ledger.map(row => [row.amount, row.providerChargeId, row.reason])).toEqual([
    [total / 2, 'py_trial', 'Refund confirmed by Stripe refund.updated'], [total / 2, 'py_trial', 'Refund confirmed by Stripe refund.updated'],
  ]);

  // The proof keeps the endpoint's own version; Thai QR stays in test until the owner confirms.
  const proven = await h.settings();
  expect(proven.readiness).toMatchObject({
    promptpay: 'trial',
    promptPayProof: { paymentIntentId: 'pi_trial', apiVersion: ENDPOINT_VERSION, amountMinor: total, confirmedAt: null, staleVersion: null },
  });
  const history = await h.t.run(ctx => ctx.db.query('recordChanges').withIndex('by_entityType_and_entityId_and_recordedAt', q => q.eq('entityType', 'guestPayments').eq('entityId', 'default')).collect());
  expect(history.filter(row => row.kind === 'promptpay_proof_recorded')).toHaveLength(1);
  expect(await h.offered(stranger)).toEqual({ offered: false, blocker: 'off' });

  // A proof belongs to the Stripe key it was made with.
  vi.stubEnv('STRIPE_SECRET_KEY', 'sk_test_rolled');
  expect((await h.settings()).readiness).toMatchObject({ promptpay: 'trial', promptPayProof: null });
  await expect(h.confirm()).rejects.toThrow('refund it in full first');
  vi.stubEnv('STRIPE_SECRET_KEY', 'sk_test_hosted');

  await h.confirm();
  expect((await h.settings()).readiness.promptpay).toBe('on');
  expect(await h.offered(stranger)).toEqual({ offered: true, blocker: null });
  // A new key goes back to test until it is proven again.
  vi.stubEnv('STRIPE_SECRET_KEY', 'sk_test_rolled');
  expect((await h.settings()).readiness.promptpay).toBe('trial');
  expect(await h.offered(stranger)).toEqual({ offered: false, blocker: 'off' });
  vi.stubEnv('STRIPE_SECRET_KEY', 'sk_test_hosted');
  // Switching off keeps the proof: on again, it is still valid for this key and version.
  await h.setSwitch(false);
  expect((await h.settings()).readiness.promptpay).toBe('off');
  expect(await h.offered(stranger)).toEqual({ offered: false, blocker: 'off' });
  await h.setSwitch(true);
  expect((await h.settings()).readiness.promptpay).toBe('on');
});

it('holds a stay event from another webhook version for staff and puts Thai QR back in test', async () => {
  const h = await setup();
  const mine = await h.stay('Owner@Example.com');
  const session = await h.payQr(mine, 'cs_proof', 'pi_proof');
  await deliver(h.t, event('checkout.session.completed', { ...session, payment_status: 'paid' }));
  await deliver(h.t, event('refund.updated', refund('pyr_proof', 'pi_proof', 'py_proof', session.amount_total, 'succeeded')));
  await h.confirm();
  expect((await h.settings()).readiness.promptpay).toBe('on');

  const guest = await h.stay('guest@example.com');
  const paid = await h.payQr(guest, 'cs_newer', 'pi_newer');
  expect(await deliver(h.t, event('checkout.session.completed', { ...paid, payment_status: 'unpaid' }))).toBe(200);
  // The money is still recorded, but staff check the event and Thai QR is back in test.
  expect(await deliver(h.t, event('checkout.session.async_payment_succeeded', { ...paid, payment_status: 'paid' }, { version: '2026-11-18.endive' }))).toBe(200);
  expect(await h.read(guest)).toMatchObject({ paymentStatus: 'paid' });
  const held = (await h.issues()).review;
  expect(held).toMatchObject([{ kind: 'captured', objectId: 'cs_newer' }]);
  expect(held[0].note).toContain('Thai QR was proven with 2025-06-30.basil');
  const settings = await h.settings();
  expect(settings.readiness).toMatchObject({ promptpay: 'trial', promptPayProof: { apiVersion: ENDPOINT_VERSION, staleVersion: '2026-11-18.endive' } });
  await expect(h.confirm()).rejects.toThrow('Stripe now sends webhook API version 2026-11-18.endive');
  // One history entry for the change, however many events come with it.
  await deliver(h.t, event('refund.created', refund('pyr_newer', 'pi_newer', 'py_newer', 1000, 'requires_action'), { version: '2026-11-18.endive' }));
  const history = await h.t.run(ctx => ctx.db.query('recordChanges').withIndex('by_entityType_and_entityId_and_recordedAt', q => q.eq('entityType', 'guestPayments').eq('entityId', 'default')).collect());
  expect(history.filter(row => row.kind === 'promptpay_webhook_version_changed')).toHaveLength(1);
  expect((await h.issues()).review).toHaveLength(2);
  // Held rows close only by staff.
  await h.owner.mutation(api.bookings.payments.stripe.resolveHostedPaymentIssue, { id: held[0].id, note: 'Checked in Stripe: paid in full.' });
  expect((await h.issues()).review).toHaveLength(1);
});

it('releases a pending stay when Stripe does not confirm Thai QR within three days, and closes that review if the money still comes', async () => {
  const h = await setup();
  const mine = await h.stay('Owner@Example.com');
  const session = await h.payQr(mine, 'cs_slow', 'pi_slow');
  const start = Date.now();
  expect(await deliver(h.t, event('checkout.session.completed', { ...session, payment_status: 'unpaid' }))).toBe(200);
  const held = await h.read(mine);
  expect(held.stripeCheckoutExpiresAt).toBeGreaterThanOrEqual(start + 72 * HOUR);
  const scheduled = await h.t.run(ctx => ctx.db.system.query('_scheduled_functions').collect());
  expect(scheduled.some(job => job.name.includes('expireCheckout') && job.scheduledTime >= start + 72 * HOUR)).toBe(true);

  vi.spyOn(Date, 'now').mockReturnValue(start + 72 * HOUR + 1000);
  await h.t.mutation(internal.bookings.payments.stripe.expireCheckout, { bookingId: mine.bookingId, sessionId: 'cs_slow' });
  expect(await h.read(mine)).toMatchObject({ status: 'cancelled' });
  expect(await h.t.run(ctx => ctx.db.query('availability').collect())).toHaveLength(0);
  expect((await h.issues()).review).toMatchObject([{ kind: 'processing', objectId: 'cs_slow' }]);
  expect((await h.issues()).review[0].note).toContain('within three days');

  // The bank pays after all: the stay is recovered once and the review closes by itself.
  expect(await deliver(h.t, event('checkout.session.async_payment_succeeded', { ...session, payment_status: 'paid' }))).toBe(200);
  expect(await h.read(mine)).toMatchObject({ paymentStatus: 'paid', amountPaid: session.amount_total });
  expect(await h.issues()).toEqual({ waiting: [], review: [] });
  expect((await h.rows()).find(row => row.kind === 'processing')?.note).toBe('Stripe confirmed the payment and it was recorded on the stay.');
});

it('lets an unpaid completion that arrives after the payment was recorded or failed change nothing', async () => {
  const h = await setup();
  // Paid first, then an older unpaid completion of the same session.
  const first = await h.stay('Owner@Example.com');
  const paid = await h.payQr(first, 'cs_paid_first', 'pi_paid_first');
  const created = Math.floor(Date.now() / 1000);
  expect(await deliver(h.t, event('checkout.session.async_payment_succeeded', { ...paid, payment_status: 'paid' }, { created }))).toBe(200);
  expect(await deliver(h.t, event('checkout.session.completed', { ...paid, payment_status: 'unpaid' }, { created: created - 5 }))).toBe(200);
  const booking = await h.read(first);
  expect(booking).toMatchObject({ paymentStatus: 'paid' });
  expect(booking.stripeCheckoutProcessingAt).toBeUndefined();
  expect((await h.rows()).find(row => row.kind === 'processing')).toMatchObject({ state: 'done', note: 'Arrived after the payment was recorded.' });

  // Failed first, then the unpaid completion.
  const second = await h.stay('owner@example.com');
  const failed = await h.payQr(second, 'cs_failed_first', 'pi_failed_first');
  expect(await deliver(h.t, event('checkout.session.async_payment_failed', { ...failed, payment_status: 'unpaid' }))).toBe(200);
  expect(await deliver(h.t, event('checkout.session.completed', { ...failed, payment_status: 'unpaid' }))).toBe(200);
  const freed = await h.read(second);
  expect(freed.stripeCheckoutSessionId).toBeUndefined();
  expect(freed.stripeCheckoutProcessingAt).toBeUndefined();
  expect((await h.rows()).filter(row => row.objectId === 'cs_failed_first').map(row => [row.kind, row.state, row.note]))
    .toEqual([['closed_unpaid', 'done', undefined], ['processing', 'done', 'Arrived after Stripe reported the payment failed.']]);
  expect(await h.issues()).toEqual({ waiting: [], review: [] });
});

it('closes the review of an unpaid completion that came after the session and hold ended, once its money is recorded', async () => {
  const h = await setup();
  const mine = await h.stay('Owner@Example.com');
  const session = await h.payQr(mine, 'cs_late', 'pi_late');
  vi.spyOn(Date, 'now').mockReturnValue(Date.now() + 2 * HOUR + 1000);
  await h.t.mutation(internal.bookings.payments.stripe.expireCheckout, { bookingId: mine.bookingId, sessionId: 'cs_late' });
  expect(await h.read(mine)).toMatchObject({ status: 'cancelled' });
  expect(await deliver(h.t, event('checkout.session.completed', { ...session, payment_status: 'unpaid' }))).toBe(200);
  const review = (await h.issues()).review;
  expect(review).toMatchObject([{ kind: 'processing', objectId: 'cs_late' }]);
  expect(review[0].note).toContain('closes by itself');
  expect(await deliver(h.t, event('checkout.session.async_payment_succeeded', { ...session, payment_status: 'paid' }))).toBe(200);
  expect(await h.read(mine)).toMatchObject({ paymentStatus: 'paid' });
  expect(await h.issues()).toEqual({ waiting: [], review: [] });
});

it('tells staff a returned Thai QR refund is already counted, so it is never refunded twice', async () => {
  const h = await setup();
  const mine = await h.stay('Owner@Example.com');
  const session = await h.payQr(mine, 'cs_return', 'pi_return');
  await deliver(h.t, event('checkout.session.completed', { ...session, payment_status: 'paid' }));
  const t0 = Math.floor(Date.now() / 1000);
  const step = (status: string, offset: number) => deliver(h.t, event('refund.updated', refund('pyr_back', 'pi_return', 'py_return', 5000, status), { created: t0 + offset }));
  expect(await step('requires_action', 1)).toBe(200);
  expect((await h.issues()).waiting[0].note).toContain('Stripe has emailed the guest for the bank account');
  expect(await step('pending', 2)).toBe(200);
  expect(await step('succeeded', 3)).toBe(200);
  expect((await h.read(mine)).amountRefunded).toBe(5000);
  // Stripe's documented path: the guest's bank sends it back, then it fails after 45 days.
  expect(await step('requires_action', 4)).toBe(200);
  const returned = (await h.issues()).waiting;
  expect(returned).toMatchObject([{ kind: 'refund_requires_action', countedInLedger: 5000 }]);
  expect(returned[0].note).toContain('do not refund again unless Stripe reports it failed');
  expect(await step('failed', 5)).toBe(200);
  const failed = await h.issues();
  expect(failed.waiting).toEqual([]);
  expect(failed.review).toMatchObject([{ kind: 'refund_failed', countedInLedger: 5000 }]);
  expect(failed.review[0].note).toContain('already counts ฿50.00 as refunded');
  expect(failed.review[0].note).toContain('do not record another refund');
  // The ledger still shows the one refund, once.
  expect((await h.read(mine)).amountRefunded).toBe(5000);
  expect(await h.t.run(ctx => ctx.db.query('bookingRefunds').collect())).toHaveLength(1);
  // A refund that never went out is not counted: staff refund another way and record it.
  expect(await deliver(h.t, event('refund.failed', refund('pyr_never', 'pi_return', 'py_return', 3000, 'failed')))).toBe(200);
  const never = (await h.issues()).review.find(row => row.objectId === 'pyr_never')!;
  expect(never.countedInLedger).toBeNull();
  expect(never.note).toContain('does not count it as refunded');
});

it('ranks same-second refund statuses, and lets staff close one Stripe never finished after its check date', async () => {
  const h = await setup();
  const mine = await h.stay('Owner@Example.com');
  const session = await h.payQr(mine, 'cs_tie', 'pi_tie');
  await deliver(h.t, event('checkout.session.completed', { ...session, payment_status: 'paid' }));
  const created = Math.floor(Date.now() / 1000);
  // `succeeded` arrives before `pending` from the same second: the final status stands.
  expect(await deliver(h.t, event('refund.updated', refund('pyr_tie', 'pi_tie', 'py_tie', 4000, 'succeeded'), { created }))).toBe(200);
  expect(await deliver(h.t, event('refund.created', refund('pyr_tie', 'pi_tie', 'py_tie', 4000, 'pending'), { created }))).toBe(200);
  expect(await h.issues()).toEqual({ waiting: [], review: [] });
  expect((await h.read(mine)).amountRefunded).toBe(4000);

  // A refund that waits for the guest's bank account past Stripe's 45 days with no news.
  expect(await deliver(h.t, event('refund.created', refund('pyr_wait', 'pi_tie', 'py_tie', 1000, 'requires_action'), { created }))).toBe(200);
  const [waiting] = (await h.issues()).waiting;
  expect(waiting).toMatchObject({ objectId: 'pyr_wait', nextCheckAt: created * 1000 + 46 * 24 * HOUR });
  await expect(h.owner.mutation(api.bookings.payments.stripe.resolveHostedPaymentIssue, { id: waiting.id, note: 'Checked' })).rejects.toThrow('still working on this one');
  vi.spyOn(Date, 'now').mockReturnValue(created * 1000 + 47 * 24 * HOUR);
  await h.owner.mutation(api.bookings.payments.stripe.resolveHostedPaymentIssue, { id: waiting.id, note: 'Stripe shows it cancelled; guest refunded by bank transfer.' });
  expect(await h.issues()).toEqual({ waiting: [], review: [] });
});

const REFUSED = 'Thai QR refunds are made in Stripe and are recorded here automatically when Stripe confirms them.';

it('refuses a Stripe refund typed in by hand on a Thai QR stay, on its own or with a cancel, and the cancel still works without one', async () => {
  const h = await setup();
  const mine = await h.stay('Owner@Example.com');
  const session = await h.payQr(mine, 'cs_hand', 'pi_hand');
  await deliver(h.t, event('checkout.session.completed', { ...session, payment_status: 'paid' }));
  const t0 = Math.floor(Date.now() / 1000);
  // Staff refund ฿20 in Stripe's dashboard; it waits for the guest's bank account.
  expect(await deliver(h.t, event('refund.created', refund('pyr_h', 'pi_hand', 'py_hand', 2000, 'requires_action'), { created: t0 }))).toBe(200);
  const handRefund = { amount: 2000, currency: 'THB', method: 'stripe' as const, reason: 'Refunded in dashboard', idempotencyKey: 'manual-qr' };
  const cancel = async (refundInput?: typeof handRefund) => h.owner.mutation(api.bookings.commands.cancelStay.cancelStay, {
    bookingId: mine.bookingId, expectedRevision: (await h.read(mine)).revision!, reason: 'Guest cancelled', notifyGuest: false, ...(refundInput ? { refund: refundInput } : {}),
  });
  await expect(cancel(handRefund)).rejects.toThrow(REFUSED);
  expect(await h.read(mine)).toMatchObject({ status: 'confirmed', amountRefunded: 0 });
  await cancel();
  expect(await h.read(mine)).toMatchObject({ status: 'cancelled', amountRefunded: 0 });
  await expect(h.owner.mutation(api.bookings.commands.recordRefund.recordRefund, { bookingId: mine.bookingId, expectedRevision: (await h.read(mine)).revision!, ...handRefund }))
    .rejects.toThrow(REFUSED);
  // The guest never gives a bank account: the stay never counted it, so staff refund another way and record that.
  expect(await deliver(h.t, event('refund.failed', refund('pyr_h', 'pi_hand', 'py_hand', 2000, 'failed'), { created: t0 + 1 }))).toBe(200);
  const [failed] = (await h.issues()).review;
  expect(failed).toMatchObject({ objectId: 'pyr_h', countedInLedger: null });
  expect(failed.note).toContain('does not count it as refunded');
  await h.owner.mutation(api.bookings.commands.recordRefund.recordRefund, {
    bookingId: mine.bookingId, expectedRevision: (await h.read(mine)).revision!, ...handRefund, method: 'transfer', reason: 'Bank transfer after Stripe failed', idempotencyKey: 'transfer-qr',
  });
  // A later Thai QR refund still reaches the stay from Stripe.
  expect(await deliver(h.t, event('refund.updated', refund('pyr_b', 'pi_hand', 'py_hand', 3000, 'succeeded'), { created: t0 + 2 }))).toBe(200);
  expect((await h.read(mine)).amountRefunded).toBe(5000);
  expect((await h.t.run(ctx => ctx.db.query('bookingRefunds').collect())).map(row => [row.method, row.amount])).toEqual([['transfer', 2000], ['stripe', 3000]]);
});

it('says whether a failed card refund is already counted from charge.refunded, and notes a capture sent to review', async () => {
  const h = await setup({ switchOn: false });
  const mine = await h.stay('guest@example.com');
  await h.t.action(api.bookings.payments.stripe.createCheckout, mine);
  const booking = await h.read(mine);
  const session = {
    id: 'cs_unused', client_reference_id: mine.bookingId, amount_total: booking.stripeCheckoutAmount!, currency: 'thb', payment_intent: 'pi_card',
    payment_method_types: ['card'], metadata: { bookingId: mine.bookingId, attempt: String(booking.checkoutAttempt), method: 'card' },
  };
  expect(await deliver(h.t, event('checkout.session.completed', { ...session, payment_status: 'paid' }))).toBe(200);
  // A second debit on the same session is not new money: it goes to capture review, and its row says so.
  expect(await deliver(h.t, event('checkout.session.completed', { ...session, payment_intent: 'pi_card_again', payment_status: 'paid' }))).toBe(200);
  expect((await h.rows()).filter(row => row.kind === 'captured').map(row => row.note)).toEqual([undefined, 'Sent to capture review: Checkout replay mismatch']);

  const refundOf = (id: string, amount: number, status: string) => ({ ...refund(id, 'pi_card', 'ch_card', amount, status) });
  expect(await deliver(h.t, event('refund.created', refundOf('re_counted', 3000, 'pending')))).toBe(200);
  expect(await deliver(h.t, event('charge.refunded', {
    id: 'ch_card', payment_intent: 'pi_card', amount: session.amount_total, amount_refunded: 3000, currency: 'thb', refunds: { data: [{ id: 're_counted', amount: 3000, currency: 'thb', status: 'pending' }] },
  }))).toBe(200);
  expect((await h.read(mine)).amountRefunded).toBe(3000);
  expect(await deliver(h.t, event('refund.failed', refundOf('re_counted', 3000, 'failed')))).toBe(200);
  // A second refund fails before charge.refunded ever counted it.
  expect(await deliver(h.t, event('refund.created', refundOf('re_uncounted', 2000, 'pending')))).toBe(200);
  expect(await deliver(h.t, event('refund.failed', refundOf('re_uncounted', 2000, 'failed')))).toBe(200);
  // Newest first: what needs staff is never out of sight.
  const review = (await h.issues()).review;
  expect(review.map(row => [row.objectId, row.countedInLedger])).toEqual([['re_uncounted', null], ['re_counted', 3000]]);
  expect(review[1].note).toContain('already counts ฿30.00 as refunded');
  expect(review[0].note).toContain('does not count it as refunded');
});

it('records a Thai QR refund from Stripe while a guest bank transfer check holds the stay', async () => {
  const h = await setup();
  const mine = await h.stay('Owner@Example.com');
  const session = await h.payQr(mine, 'cs_locked', 'pi_locked');
  await deliver(h.t, event('checkout.session.completed', { ...session, payment_status: 'paid' }));
  // The stay later owes more and the guest sent a bank transfer for it, which staff are checking.
  await h.t.run(async ctx => {
    const branchId = await seedTestBranch(ctx);
    const now = Date.now();
    const checkId = await ctx.db.insert('guestTransferChecks', {
      bookingId: mine.bookingId, branchId, attemptKey: '2', reference: 'STAY', amountMinor: 5000, currency: 'THB', bookingRevision: 0,
      account: { version: 1, bankName: 'Bank', accountName: 'Resort', accountNumber: '1234567890' }, accountKey: '1234567890',
      subjectHash: 'test', state: 'submitted', createdAt: now, submittedAt: now, deadlineAt: now + HOUR, dueAt: now + HOUR,
    });
    await ctx.db.patch(mine.bookingId, { activeTransferCheckId: checkId });
  });
  expect(await deliver(h.t, event('refund.updated', refund('pyr_locked', 'pi_locked', 'py_locked', 2000, 'succeeded')))).toBe(200);
  expect(await h.read(mine)).toMatchObject({ amountRefunded: 2000 });
  expect((await h.read(mine)).activeTransferCheckId).toBeDefined();
  expect(await h.issues()).toEqual({ waiting: [], review: [] });
});

/**
 * A ฿20 Stripe refund typed in by hand before the stay's Thai QR payment (refused once there is one),
 * on another charge, on a cancelled stay.
 */
async function olderHandRefund(h: Awaited<ReturnType<typeof setup>>, s: Stay) {
  const refundId = await h.t.run(async ctx => {
    const booking = (await ctx.db.get(s.bookingId))!;
    await ctx.db.patch(s.bookingId, { status: 'cancelled', amountRefunded: 2000 });
    return await ctx.db.insert('bookingRefunds', {
      bookingId: s.bookingId, amount: 2000, currency: 'THB', method: 'stripe', reason: 'Refunded in dashboard', context: 'cancellation',
      effectiveAt: Date.now(), recordedAt: Date.now(), recordedBy: 'owner@example.com', idempotencyKey: 'manual-older', netBefore: booking.amountPaid, netAfter: booking.amountPaid - 2000,
    });
  });
  const link = async (chargeId: string, providerRefundId: string) => h.owner.mutation(api.bookings.payments.stripe.linkRecordedStripeRefund, {
    bookingId: s.bookingId, refundId, expectedRevision: (await h.read(s)).revision!, chargeId, providerRefundId,
  });
  return { link };
}

it('after a webhook version change, puts Thai QR back in test but holds only Thai QR events for staff', async () => {
  const h = await setup();
  const mine = await h.stay('Owner@Example.com');
  const proof = await h.payQr(mine, 'cs_v_proof', 'pi_v_proof');
  await deliver(h.t, event('checkout.session.completed', { ...proof, payment_status: 'paid' }));
  await deliver(h.t, event('refund.updated', refund('pyr_vproof', 'pi_v_proof', 'py_vproof', proof.amount_total, 'succeeded')));
  await h.confirm();
  expect((await h.settings()).readiness.promptpay).toBe('on');

  const newer = { version: '2026-11-18.endive' };
  for (const n of [1, 2, 3]) {
    const guest = await h.stay(`guest${n}@example.com`);
    const paid = await h.payCard(guest, `cs_card_${n}`, `pi_card_${n}`);
    expect(await deliver(h.t, event('checkout.session.completed', paid, newer))).toBe(200);
    expect(await h.read(guest)).toMatchObject({ paymentStatus: 'paid' });
    expect(await deliver(h.t, event('refund.created', refund(`re_card${n}`, `pi_card_${n}`, `ch_card${n}`, 1000, 'pending'), newer))).toBe(200);
  }
  expect(await h.issues()).toMatchObject({ review: [] });
  expect((await h.rows()).filter(row => row.tender === 'card').every(row => row.state !== 'review' && row.apiVersion === '2026-11-18.endive')).toBe(true);
  expect((await h.settings()).readiness).toMatchObject({ promptpay: 'trial', promptPayProof: { staleVersion: '2026-11-18.endive' } });
  // A Thai QR event at the new version still waits for staff.
  const again = await h.stay('owner@example.com');
  const qr = await h.payQr(again, 'cs_v_qr', 'pi_v_qr');
  expect(await deliver(h.t, event('checkout.session.completed', { ...qr, payment_status: 'unpaid' }, newer))).toBe(200);
  expect((await h.issues()).review).toMatchObject([{ kind: 'processing', objectId: 'cs_v_qr', tender: 'promptpay' }]);
});

it('keeps a Thai QR refund that arrives before its payment is recorded, and counts it when the payment is', async () => {
  const h = await setup();
  const mine = await h.stay('Owner@Example.com');
  const session = await h.payQr(mine, 'cs_early_refund', 'pi_early_refund');
  expect(await deliver(h.t, event('refund.updated', refund('pyr_early', 'pi_early_refund', 'py_early', 2000, 'succeeded')))).toBe(200);
  const early = (await h.rows()).find(row => row.objectId === 'pyr_early')!;
  expect(early).toMatchObject({ state: 'done', paymentIntentId: 'pi_early_refund' });
  expect(early.bookingId).toBeUndefined();
  expect(await deliver(h.t, event('checkout.session.completed', { ...session, payment_status: 'paid' }))).toBe(200);
  expect(await h.read(mine)).toMatchObject({ paymentStatus: 'paid', amountRefunded: 2000 });
  expect((await h.rows()).find(row => row.objectId === 'pyr_early')).toMatchObject({ bookingId: mine.bookingId, tender: 'promptpay' });
  // The week-later cleanup keeps a row its payment claimed.
  await h.t.mutation(internal.bookings.payments.stripe.dropUnclaimedRefund, { id: early._id });
  expect((await h.rows()).find(row => row.objectId === 'pyr_early')).toBeDefined();
});

it('drops an early refund row a week later when no stay payment claimed it', async () => {
  const h = await setup();
  expect(await deliver(h.t, event('refund.updated', refund('pyr_foreign', 'pi_foreign', 'py_foreign', 1000, 'succeeded')))).toBe(200);
  const [row] = await h.rows();
  const jobs = await h.t.run(ctx => ctx.db.system.query('_scheduled_functions').collect());
  const drop = jobs.find(job => job.name.includes('dropUnclaimedRefund'))!;
  expect(drop.args).toEqual([{ id: row._id }]);
  expect(drop.scheduledTime - row.receivedAt).toBeGreaterThanOrEqual(7 * 24 * HOUR - 1000);
  await h.t.mutation(internal.bookings.payments.stripe.dropUnclaimedRefund, { id: row._id });
  expect(await h.rows()).toEqual([]);
});

it('updates a failed card refund\'s note when a late charge.refunded counts it after all', async () => {
  const h = await setup({ switchOn: false });
  const mine = await h.stay('guest@example.com');
  const paid = await h.payCard(mine, 'cs_card_late', 'pi_card_late');
  await deliver(h.t, event('checkout.session.completed', paid));
  const created = Math.floor(Date.now() / 1000);
  await deliver(h.t, event('refund.created', refund('re_late', 'pi_card_late', 'ch_late', 3000, 'pending'), { created }));
  await deliver(h.t, event('refund.failed', refund('re_late', 'pi_card_late', 'ch_late', 3000, 'failed'), { created: created + 1 }));
  expect((await h.issues()).review).toMatchObject([{ objectId: 're_late', countedInLedger: null }]);
  // The snapshot Stripe took when the refund was created arrives late.
  expect(await deliver(h.t, event('charge.refunded', {
    id: 'ch_late', payment_intent: 'pi_card_late', amount: paid.amount_total, amount_refunded: 3000, currency: 'thb', refunds: { data: [{ id: 're_late', amount: 3000, currency: 'thb', status: 'pending' }] },
  }, { created }))).toBe(200);
  expect((await h.read(mine)).amountRefunded).toBe(3000);
  const [row] = (await h.issues()).review;
  expect(row).toMatchObject({ objectId: 're_late', countedInLedger: 3000 });
  expect(row.note).toContain('already counts ฿30.00 as refunded');
});

it('keeps a returned and failed Thai QR refund counted when a later refund on the charge succeeds, whether staff closed it or not', async () => {
  const h = await setup();
  for (const [n, close] of [[1, true], [2, false]] as const) {
    const mine = await h.stay('Owner@Example.com');
    const session = await h.payQr(mine, `cs_back${n}`, `pi_back${n}`);
    await deliver(h.t, event('checkout.session.completed', { ...session, payment_status: 'paid' }));
    const t0 = Math.floor(Date.now() / 1000);
    const step = (id: string, amount: number, status: string, offset: number) =>
      deliver(h.t, event('refund.updated', refund(`pyr_${id}${n}`, `pi_back${n}`, `py_back${n}`, amount, status), { created: t0 + offset }));
    expect(await step('a', 2000, 'succeeded', 1)).toBe(200);
    expect((await h.read(mine)).amountRefunded).toBe(2000);
    // The guest's bank sends it back, then Stripe gives up: staff are told to send the ฿20 another way.
    expect(await step('a', 2000, 'requires_action', 2)).toBe(200);
    expect(await step('a', 2000, 'failed', 3)).toBe(200);
    const [failed] = (await h.issues()).review;
    expect(failed).toMatchObject({ objectId: `pyr_a${n}`, countedInLedger: 2000 });
    expect(failed.note).toContain('already counts ฿20.00 as refunded');
    if (close) await h.owner.mutation(api.bookings.payments.stripe.resolveHostedPaymentIssue, { id: failed.id, note: 'Sent ฿20.00 by bank transfer.' });
    expect(await step('b', 3000, 'succeeded', 4)).toBe(200);
    // ฿30 through Stripe plus the ฿20 the stay kept for the failed refund: the guest got ฿50 back.
    expect((await h.read(mine)).amountRefunded).toBe(5000);
    const ledger = await h.t.run(ctx => ctx.db.query('bookingRefunds').collect());
    expect(ledger.filter(row => row.bookingId === mine.bookingId).map(row => row.amount)).toEqual([2000, 3000]);
    const row = (await h.rows()).find(r => r._id === failed.id)!;
    expect(row).toMatchObject({ state: close ? 'done' : 'review', countedMinor: 2000 });
    if (close) {
      expect(row.note).toBe('Sent ฿20.00 by bank transfer.');
      expect(await h.issues()).toEqual({ waiting: [], review: [] });
    } else {
      expect(row.note).toBe(failed.note);
      expect(row.note).not.toContain('does not count it');
    }
  }
});

it('sends a failed card refund back to staff, not counted twice, when a later card refund raises Stripe\'s total', async () => {
  const h = await setup({ switchOn: false });
  const mine = await h.stay('guest@example.com');
  const paid = await h.payCard(mine, 'cs_cardfail', 'pi_cardfail');
  await deliver(h.t, event('checkout.session.completed', paid));
  const t0 = Math.floor(Date.now() / 1000);
  const charge = (refunded: number, created: number) => deliver(h.t, event('charge.refunded', {
    id: 'ch_cardfail', payment_intent: 'pi_cardfail', amount: paid.amount_total, amount_refunded: refunded, currency: 'thb',
  }, { created }));
  await deliver(h.t, event('refund.created', refund('re_fa', 'pi_cardfail', 'ch_cardfail', 2000, 'pending'), { created: t0 }));
  expect(await charge(2000, t0)).toBe(200);
  await deliver(h.t, event('refund.failed', refund('re_fa', 'pi_cardfail', 'ch_cardfail', 2000, 'failed'), { created: t0 + 1 }));
  const [failed] = (await h.issues()).review;
  expect(failed).toMatchObject({ objectId: 're_fa', countedInLedger: 2000 });
  // The staff note quotes the system's opening words; it must survive the reopen whole.
  await h.owner.mutation(api.bookings.payments.stripe.resolveHostedPaymentIssue, { id: failed.id, note: 'Stripe has since reported it failed. Sent ฿20.00 by bank transfer.' });
  // Stripe does not say whether amount_refunded still includes a failed refund. Here it does not.
  await deliver(h.t, event('refund.created', refund('re_fb', 'pi_cardfail', 'ch_cardfail', 3000, 'pending'), { created: t0 + 2 }));
  expect(await charge(3000, t0 + 2)).toBe(200);
  expect((await h.read(mine)).amountRefunded).toBe(3000);
  const [back] = (await h.issues()).review;
  expect(back).toMatchObject({ id: failed.id, objectId: 're_fa', countedInLedger: 2000 });
  expect(back.note).toContain('Stripe has since reported it failed. Sent ฿20.00 by bank transfer. Stripe has since reported ฿30.00 refunded in total on charge ch_cardfail');
  expect(back.note).toContain('record that as a refund on the stay, by the way you sent it and not as a Stripe refund');
  // Another raise updates the same paragraph instead of adding one.
  await deliver(h.t, event('refund.created', refund('re_fc', 'pi_cardfail', 'ch_cardfail', 1000, 'pending'), { created: t0 + 3 }));
  expect(await charge(4000, t0 + 3)).toBe(200);
  const [again] = (await h.issues()).review;
  expect(again.note).toContain('Stripe has since reported it failed. Sent ฿20.00 by bank transfer. Stripe has since reported ฿40.00 refunded in total');
  expect(again.note!.split('Stripe has since reported')).toHaveLength(3);
});

it('catches a Thai QR charge up when staff link a hand-entered refund that belongs to another charge', async () => {
  const h = await setup();
  const mine = await h.stay('Owner@Example.com');
  const session = await h.payQr(mine, 'cs_other', 'pi_other_link');
  await deliver(h.t, event('checkout.session.completed', { ...session, payment_status: 'paid' }));
  const { link } = await olderHandRefund(h, mine);
  expect(await deliver(h.t, event('refund.updated', refund('pyr_qr', 'pi_other_link', 'py_qr', 3000, 'succeeded')))).toBe(200);
  expect((await h.read(mine)).amountRefunded).toBe(2000);
  const [behind] = (await h.issues()).review;
  expect(behind.note).toMatch(/not linked to its Stripe charge and refund ids \(฿20\.00 recorded \d{1,2} \w{3} \d{4}\)/);
  // A hand entry never stands for a Thai QR refund.
  await expect(link('ch_other', 'xx_other')).rejects.toThrow('actual Stripe charge and refund identifiers');
  await expect(link('py_qr', 're_other')).rejects.toThrow(REFUSED);
  await expect(link('ch_other', 'pyr_qr')).rejects.toThrow(REFUSED);
  await link('ch_other', 're_other');
  expect((await h.read(mine)).amountRefunded).toBe(5000);
  expect(await h.issues()).toEqual({ waiting: [], review: [] });
});

it('refuses linking a manual Stripe refund to a Thai QR refund stored with non-py_/pyr_ IDs', async () => {
  const h = await setup();
  const mine = await h.stay('Owner@Example.com');
  const session = await h.payQr(mine, 'cs_stored_tender', 'pi_stored_tender');
  await deliver(h.t, event('checkout.session.completed', { ...session, payment_status: 'paid' }));
  const { link } = await olderHandRefund(h, mine);
  expect(await deliver(h.t, event('refund.updated', refund('re_qrstored', 'pi_stored_tender', 'ch_qrstored', 2000, 'succeeded')))).toBe(200);
  await expect(link('ch_qrstored', 're_qrstored')).rejects.toThrow(REFUSED);
});

it('puts early refunds in front of staff when their payment lands: a waiting one, and one the ledger cannot count', async () => {
  const h = await setup();
  const mine = await h.stay('Owner@Example.com');
  const session = await h.payQr(mine, 'cs_early_staff', 'pi_early_staff');
  // A Stripe refund typed in by hand on this stay that nobody linked holds back every provider refund.
  await h.t.run(ctx => ctx.db.insert('bookingRefunds', {
    bookingId: mine.bookingId, amount: 1000, currency: 'THB', method: 'stripe', reason: 'Refunded in dashboard', context: 'credit',
    effectiveAt: Date.now(), recordedAt: Date.now(), recordedBy: 'owner@example.com', idempotencyKey: 'manual-early', netBefore: 0, netAfter: 0,
  }));
  const t0 = Math.floor(Date.now() / 1000);
  expect(await deliver(h.t, event('refund.created', refund('pyr_wait', 'pi_early_staff', 'py_earlystaff', 1000, 'requires_action'), { created: t0 }))).toBe(200);
  expect(await deliver(h.t, event('refund.updated', refund('pyr_sent', 'pi_early_staff', 'py_earlystaff', 2000, 'succeeded'), { created: t0 }))).toBe(200);
  expect(await h.issues()).toEqual({ waiting: [], review: [] });
  expect(await deliver(h.t, event('checkout.session.completed', { ...session, payment_status: 'paid' }))).toBe(200);
  expect(await h.read(mine)).toMatchObject({ paymentStatus: 'paid', amountRefunded: 0 });
  const { waiting, review } = await h.issues();
  expect(waiting).toMatchObject([{ objectId: 'pyr_wait', bookingId: mine.bookingId, tender: 'promptpay', nextCheckAt: t0 * 1000 + 46 * 24 * HOUR }]);
  expect(waiting[0].note).toBe('Arrived before its payment was recorded. Stripe has emailed the guest for the bank account to send this refund of ฿10.00 to.');
  expect(review).toMatchObject([{ objectId: 'pyr_sent', bookingId: mine.bookingId }]);
  expect(review[0].note).toContain('not linked to its Stripe charge and refund ids');
});

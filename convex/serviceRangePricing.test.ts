// @vitest-environment edge-runtime
import { convexTest } from 'convex-test';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { api, internal } from './_generated/api';
import type { Id } from './_generated/dataModel';
import schema from './schema';
import { presentMutationToolResult } from './concierge/tools/presentation';
import { proposalReply } from './shared/conciergeCopy';
import { visitRecognizedRevenue } from './marketing/model';
import { DEFAULT_RANGE_CANCELLATION, type RangedPrice } from './shared/rangedPrice';
import { localDateTimeUtc } from './shared/schedule';
import { includedServiceVat } from './shared/serviceVat';
import { sendingOn } from './testing/appointments.test-support';
import { asTestOwner, seedTestBranch } from './testing/staff.test-support';
import { fixtureGuestTokenHash } from './testing/fixtures.test-support';
import { resolveCommerceSettings } from './commerce/model';
import { STRIPE_API_VERSION } from './bookings/model';

// Guests are offered card here; who is offered it is guestCard.test.ts.
vi.mock('./bookings/payments/config', async original => ({ ...await original<typeof import('./bookings/payments/config')>(), cardOfferedTo: async () => true }));

const modules = import.meta.glob('./**/*.ts');
const WEBHOOK_SECRET = 'whsec_service_range_test';
const NOW = Date.UTC(2026, 11, 3, 2, 0, 0); // 09:00 Asia/Bangkok
const DATE = '2026-12-10';
const SLOT_START = localDateTimeUtc(DATE, '10:00');
const HOURS = [0, 1, 2, 3, 4, 5, 6].map((weekday) => ({ weekday, start: '09:00', end: '18:00' }));

const MASSAGE_RANGE = {
	minimum: 90000,
	maximum: 120000,
	deposit: 30000,
	conditions: 'Standard oil ฿900; premium organic oil ฿1,200.',
};

beforeEach(() => {
	vi.useFakeTimers();
	vi.setSystemTime(NOW);
	vi.stubEnv('STRIPE_SECRET_KEY', 'sk_test_service_range');
	vi.stubEnv('STRIPE_WEBHOOK_SECRET', WEBHOOK_SECRET);
	vi.stubEnv('SITE_URL', 'https://example.com');
});

afterEach(() => {
	vi.useRealTimers();
	vi.unstubAllEnvs();
	vi.unstubAllGlobals();
});

async function signStripeWebhook(payload: string, secret = WEBHOOK_SECRET, timestamp = Math.floor(Date.now() / 1000)) {
	const encoder = new TextEncoder();
	const key = await crypto.subtle.importKey('raw', encoder.encode(secret), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
	const digest = await crypto.subtle.sign('HMAC', key, encoder.encode(`${timestamp}.${payload}`));
	const signature = Array.from(new Uint8Array(digest)).map((b) => b.toString(16).padStart(2, '0')).join('');
	return `t=${timestamp},v1=${signature}`;
}

function mockStripeCheckout(sessionId: string) {
	const requests: Array<{ url: string; headers: HeadersInit | undefined; params: URLSearchParams }> = [];
	const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
		const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
		const bodyText = init?.body instanceof URLSearchParams ? init.body.toString() : String(init?.body ?? '');
		const params = new URLSearchParams(bodyText);
		requests.push({ url, headers: init?.headers, params });
		const expiresAt = Number(params.get('expires_at')) || Math.floor(Date.now() / 1000) + 3600;
		return new Response(JSON.stringify({
			id: sessionId,
			url: `https://checkout.stripe.com/c/pay/${sessionId}`,
			expires_at: expiresAt,
		}), { status: 200, headers: { 'Content-Type': 'application/json' } });
	});
	vi.stubGlobal('fetch', fetchMock);
	return { fetchMock, requests };
}

async function postSignedWebhook(t: ReturnType<typeof convexTest>, event: Record<string, unknown>, secret = WEBHOOK_SECRET) {
	const body = JSON.stringify(event);
	const signature = await signStripeWebhook(body, secret);
	return await t.fetch('/stripe/webhook', {
		method: 'POST',
		headers: { 'stripe-signature': signature, 'content-type': 'application/json' },
		body,
	});
}

async function setup(rangedPrice: RangedPrice = MASSAGE_RANGE) {
	const t = convexTest(schema, modules);
	const admin = await asTestOwner(t, { emailVerified: true, email: 'manager@example.com', tokenIdentifier: 'owner' });
	const staffId = await admin.mutation(api.services.commands.createStaff.createStaff, {
		name: 'Mali',
		role: 'Therapist',
		color: '#0f766e',
		workingHours: HOURS,
		breaks: [],
	});
	const serviceId = await admin.mutation(api.services.commands.createService.createService, {
		slug: 'aroma-massage',
		name: 'Aroma Massage',
		description: 'Tailored oil massage',
		category: 'Wellness',
		durationMin: 60,
		bufferMin: 15,
		price: rangedPrice.minimum,
		rangedPrice,
		currency: 'THB',
		staffIds: [staffId],
	});
	const createAppointment = (start = SLOT_START, extra?: { guestName?: string; guestPhone?: string; guestEmail?: string; durationMin?: number }) =>
		admin.mutation(api.services.commands.createAppointment.createAppointment, {
			serviceId,
			staffId,
			start,
			durationMin: extra?.durationMin ?? 60,
			guestName: extra?.guestName ?? 'Guest One',
			guestPhone: extra?.guestPhone ?? '+66812345678',
			guestEmail: extra?.guestEmail ?? 'guest@example.com',
		});
	const guestPay = (appointmentId: string, accessToken: string) =>
		t.query(api.services.payments.stripe.getForGuestPay, { appointmentId, accessToken });
	const read = (appointmentId: Id<'appointments'>) => t.run((ctx) => ctx.db.get(appointmentId));
	return { t, admin, staffId, serviceId, createAppointment, guestPay, read };
}

it('enforces ranged catalog validation, requires reviewed terms before deposit, freezes bounds, and settles 900–1200 THB (300 deposit → 900 balance) via signed Stripe webhooks', async () => {
	const { t, admin, staffId, serviceId, createAppointment, guestPay, read } = await setup();

	// Boundary validation on ranged catalog options: invalid edits preserve the last saved version.
	for (const bad of [
		{ ...MASSAGE_RANGE, conditions: '   ' },
		{ ...MASSAGE_RANGE, deposit: 0 },
		{ ...MASSAGE_RANGE, deposit: 90001 },
		{ ...MASSAGE_RANGE, minimum: 120000, maximum: 120000 },
		{ ...MASSAGE_RANGE, minimum: 130000, maximum: 120000 },
	]) {
		await expect(admin.mutation(api.services.commands.updateService.updateService, { serviceId, rangedPrice: bad })).rejects.toThrow();
	}
	expect(await t.query(api.services.publicServices.getBySlug, { slug: 'aroma-massage' })).toMatchObject({
		slug: 'aroma-massage',
		price: 90000,
		rangedPrice: MASSAGE_RANGE,
	});

	// Create ranged appointment and check guest access control & non-PII projection.
	const created = await createAppointment();
	const { appointmentId, accessToken } = created;
	expect(await guestPay(appointmentId, '')).toBeNull();
	expect(await guestPay(appointmentId, 'wrong-token')).toBeNull();
	const initial = (await guestPay(appointmentId, accessToken))!;
	expect(initial).toMatchObject({
		payState: 'deposit_payable',
		offerChanged: false,
		offer: {
			minimum: 90000,
			maximum: 120000,
			deposit: 30000,
			dueNow: 30000,
			conditions: MASSAGE_RANGE.conditions,
			cancellationPolicy: DEFAULT_RANGE_CANCELLATION,
		},
		money: { gross: 0, refunded: 0, net: 0, owed: 0, depositDue: 30000, surplus: 0 },
	});
	expect(JSON.stringify(initial)).not.toContain('guest@example.com');
	expect(JSON.stringify(initial)).not.toContain('+66812345678');
	expect(JSON.stringify(initial)).not.toContain(accessToken);

	// Changing only conditions before payment triggers a fresh review and rejects stale offer versions.
	const updatedConditions = 'Standard oil ฿900; aromatherapy oil ฿1,050; premium organic oil ฿1,200.';
	await admin.mutation(api.services.commands.updateService.updateService, {
		serviceId,
		rangedPrice: { ...MASSAGE_RANGE, conditions: updatedConditions },
	});
	const refreshed = (await guestPay(appointmentId, accessToken))!;
	expect(refreshed.offerChanged).toBe(true);
	expect(refreshed.offer!.version).not.toBe(initial.offer!.version);
	expect(refreshed.offer!.conditions).toBe(updatedConditions);

	await expect(t.action(api.services.payments.stripe.createCheckout, {
		appointmentId,
		accessToken: 'wrong-token',
		rangeReview: { version: refreshed.offer!.version, locale: 'en' },
	})).rejects.toThrow('Appointment access denied');
	await expect(t.action(api.services.payments.stripe.createCheckout, {
		appointmentId,
		accessToken,
	})).rejects.toThrow('Review the current price range');
	await expect(t.action(api.services.payments.stripe.createCheckout, {
		appointmentId,
		accessToken,
		rangeReview: { version: initial.offer!.version, locale: 'en' },
	})).rejects.toThrow('Review the current price range');
	await expect(t.action(api.services.payments.stripe.createCheckout, {
		appointmentId,
		accessToken,
		rangeReview: { version: refreshed.offer!.version, locale: 'xx' },
	})).rejects.toThrow('Review the current price range');

	// Start deposit Stripe checkout with reviewed offer version + locale.
	const depositStripe = mockStripeCheckout('cs_dep_900_1200');
	const checkout = await t.action(api.services.payments.stripe.createCheckout, {
		appointmentId,
		accessToken,
		rangeReview: { version: refreshed.offer!.version, locale: 'th' },
	});
	expect(checkout.url).toBe('https://checkout.stripe.com/c/pay/cs_dep_900_1200');
	expect(depositStripe.requests).toHaveLength(1);
	// Service checkout pins the same Stripe API version as every other Stripe call.
	expect((depositStripe.requests[0].headers as Record<string, string>)['Stripe-Version']).toBe(STRIPE_API_VERSION);
	const depositParams = depositStripe.requests[0].params;
	expect(depositParams.get('client_reference_id')).toBe(appointmentId);
	expect(depositParams.get('metadata[entityType]')).toBe('appointment');
	expect(depositParams.get('metadata[appointmentId]')).toBe(appointmentId);
	expect(depositParams.get('metadata[paymentKind]')).toBe('deposit');
	expect(depositParams.get('metadata[offerVersion]')).toBe(refreshed.offer!.version);
	expect(depositParams.get('payment_intent_data[metadata][entityType]')).toBe('appointment');
	expect(depositParams.get('payment_intent_data[metadata][appointmentId]')).toBe(appointmentId);
	expect(depositParams.get('line_items[0][price_data][unit_amount]')).toBe('30000');
	expect(depositParams.get('line_items[0][price_data][currency]')).toBe('thb');
	expect(depositParams.get('success_url')).toContain(`/booking/pay?appointmentId=${appointmentId}&token=${accessToken}&paid=deposit`);

	// Unsigned / invalid-signature webhook must be rejected before mutating state.
	const badSig = await postSignedWebhook(t, {
		id: 'evt_bad_sig',
		created: Math.floor(Date.now() / 1000),
		type: 'checkout.session.completed',
		data: {
			object: {
				id: 'cs_dep_900_1200',
				client_reference_id: appointmentId,
				metadata: { entityType: 'appointment', appointmentId },
				payment_status: 'paid',
				amount_total: 30000,
				currency: 'thb',
				payment_intent: 'pi_dep_900_1200',
			},
		},
	}, 'wrong_secret');
	expect(badSig.status).toBe(400);
	expect((await read(appointmentId))?.amountPaid).toBe(0);

	// Deliver signed checkout.session.completed webhook + replay.
	const depositEvent = {
		id: 'evt_dep_900_1200',
		created: Math.floor(Date.now() / 1000),
		type: 'checkout.session.completed',
		data: {
			object: {
				id: 'cs_dep_900_1200',
				client_reference_id: appointmentId,
				metadata: { entityType: 'appointment', appointmentId, paymentKind: 'deposit' },
				payment_status: 'paid',
				amount_total: 30000,
				currency: 'thb',
				payment_intent: 'pi_dep_900_1200',
			},
		},
	};
	expect((await postSignedWebhook(t, depositEvent)).status).toBe(200);
	const afterDepositRev = (await read(appointmentId))!.revision;
	expect((await postSignedWebhook(t, depositEvent)).status).toBe(200);
	expect((await read(appointmentId))!.revision).toBe(afterDepositRev);

	expect(await guestPay(appointmentId, accessToken)).toMatchObject({
		payState: 'awaiting_final_price',
		offerChanged: false,
		rangeReview: { version: refreshed.offer!.version, locale: 'th', channel: 'payment_link' },
		money: { gross: 30000, refunded: 0, net: 30000, owed: 0, depositDue: 0, surplus: 0 },
	});
	expect((await read(appointmentId))?.receiptNumber).toBeUndefined();
	expect((await read(appointmentId))?.holdExpiresAt).toBeUndefined();

	// Cannot complete, collect balance, or change service before finalizing.
	await expect(admin.mutation(api.services.commands.updateAppointmentStatus.updateAppointmentStatus, {
		appointmentId, status: 'completed',
	})).rejects.toThrow('Set the final price');
	await expect(admin.mutation(api.services.commands.markAppointmentPaid.markAppointmentPaid, {
		appointmentId,
	})).rejects.toThrow('Set the final price');
	await expect(admin.mutation(api.services.commands.updateAppointmentDetails.updateAppointmentDetails, {
		appointmentId,
		expectedRevision: afterDepositRev!,
		guestName: 'Guest One',
		guestPhone: '+66812345678',
		serviceId: await admin.mutation(api.services.commands.createService.createService, {
			slug: 'other-service', name: 'Other', description: '', category: 'Wellness',
			durationMin: 60, bufferMin: 15, price: 80000, currency: 'THB', staffIds: [staffId],
		}),
	})).rejects.toThrow('deposit');

	// Catalog edit AFTER deposit never alters the frozen original 900–1200 bounds.
	await admin.mutation(api.services.commands.updateService.updateService, {
		serviceId,
		rangedPrice: { minimum: 150000, maximum: 200000, deposit: 50000, conditions: 'New seasonal pricing.' },
	});
	expect((await guestPay(appointmentId, accessToken))!.offer).toEqual(refreshed.offer);

	// Finalization rejects non-admin, out-of-bounds (1201 / 899), blank condition, stale offerVersion and stale revision.
	const finalizeArgs = {
		appointmentId,
		expectedRevision: afterDepositRev!,
		offerVersion: refreshed.offer!.version,
		price: 120000,
		condition: 'Premium organic oil',
	};
	await expect(t.mutation(api.services.commands.finalizeAppointmentRange.finalizeAppointmentRange, finalizeArgs)).rejects.toThrow('Not authenticated');
	await expect(admin.mutation(api.services.commands.finalizeAppointmentRange.finalizeAppointmentRange, { ...finalizeArgs, price: 120100 })).rejects.toThrow('inside the agreed range');
	await expect(admin.mutation(api.services.commands.finalizeAppointmentRange.finalizeAppointmentRange, { ...finalizeArgs, price: 89900 })).rejects.toThrow('inside the agreed range');
	await expect(admin.mutation(api.services.commands.finalizeAppointmentRange.finalizeAppointmentRange, { ...finalizeArgs, condition: '   ' })).rejects.toThrow();
	await expect(admin.mutation(api.services.commands.finalizeAppointmentRange.finalizeAppointmentRange, { ...finalizeArgs, offerVersion: initial.offer!.version })).rejects.toThrow('original ranged offer');
	await expect(admin.mutation(api.services.commands.finalizeAppointmentRange.finalizeAppointmentRange, { ...finalizeArgs, expectedRevision: afterDepositRev! - 1 })).rejects.toThrow('changed');

	// Finalize at 1200 THB → 900 THB balance due; exact replay is idempotent without bumping revision.
	const finalized = await admin.mutation(api.services.commands.finalizeAppointmentRange.finalizeAppointmentRange, finalizeArgs);
	expect(finalized).toEqual({ settled: false, finalTotal: 120000, owed: 90000, surplus: 0, replayed: false });
	const finalizedRev = (await read(appointmentId))!.revision!;
	expect(await admin.mutation(api.services.commands.finalizeAppointmentRange.finalizeAppointmentRange, finalizeArgs)).toEqual({
		settled: false, finalTotal: 120000, owed: 90000, surplus: 0, replayed: true,
	});
	expect((await read(appointmentId))!.revision).toBe(finalizedRev);

	// Unsettled ranged visit stays out of recognized completed-sale revenue until balance is paid.
	expect(await t.run(async (ctx) => visitRecognizedRevenue(ctx, (await ctx.db.get(appointmentId))!))).toBeNull();

	// Pre-payment adjustment forces fresh review of the updated balance (stale expectedRevision rejected).
	await admin.mutation(api.services.commands.finalizeAppointmentRange.finalizeAppointmentRange, {
		...finalizeArgs, expectedRevision: finalizedRev, price: 110000, condition: 'Aromatherapy oil',
	});
	await expect(t.action(api.services.payments.stripe.createCheckout, {
		appointmentId, accessToken, expectedRevision: finalizedRev,
	})).rejects.toThrow('final bill changed');
	const adjustedRev = (await read(appointmentId))!.revision!;
	await admin.mutation(api.services.commands.finalizeAppointmentRange.finalizeAppointmentRange, {
		...finalizeArgs, expectedRevision: adjustedRev, price: 120000, condition: 'Premium organic oil',
	});

	const balanceView = (await guestPay(appointmentId, accessToken))!;
	expect(balanceView).toMatchObject({
		payState: 'balance_payable', latestCheckoutKind: 'deposit',
		finalTotal: 120000,
		rangeFinal: { price: 120000, condition: 'Premium organic oil' },
		money: { gross: 30000, refunded: 0, net: 30000, owed: 90000, depositDue: 0, surplus: 0 },
	});

	// Online balance checkout for 900 THB + signed webhook capture + replay.
	const balanceStripe = mockStripeCheckout('cs_bal_900');
	const balanceCheckout = await t.action(api.services.payments.stripe.createCheckout, {
		appointmentId,
		accessToken,
		expectedRevision: balanceView.revision,
	});
	expect(balanceCheckout.url).toBe('https://checkout.stripe.com/c/pay/cs_bal_900');
	expect((await guestPay(appointmentId, accessToken))?.latestCheckoutKind).toBe('balance');
	expect(balanceStripe.requests[0].params.get('line_items[0][price_data][unit_amount]')).toBe('90000');
	expect(balanceStripe.requests[0].params.get('metadata[paymentKind]')).toBe('balance');
	expect(new URL(balanceStripe.requests[0].params.get('success_url')!).searchParams.get('paid')).toBe('balance');
	expect(new URL(balanceStripe.requests[0].params.get('cancel_url')!).searchParams.has('paid')).toBe(false);

	const balanceEvent = {
		id: 'evt_bal_900',
		created: Math.floor(Date.now() / 1000),
		type: 'checkout.session.completed',
		data: {
			object: {
				id: 'cs_bal_900',
				client_reference_id: appointmentId,
				metadata: { entityType: 'appointment', appointmentId, paymentKind: 'balance' },
				payment_status: 'paid',
				amount_total: 90000,
				currency: 'thb',
				payment_intent: 'pi_bal_900',
			},
		},
	};
	expect((await postSignedWebhook(t, balanceEvent)).status).toBe(200);
	expect((await postSignedWebhook(t, balanceEvent)).status).toBe(200);

	const settled = (await read(appointmentId))!;
	expect(settled).toMatchObject({
		paymentStatus: 'paid',
		amountPaid: 120000,
		price: 120000,
		receiptVatShare: includedServiceVat(120000),
	});
	expect(settled.receiptNumber).toMatch(/^SREC-/);
	expect(await guestPay(appointmentId, accessToken)).toMatchObject({
		payState: 'settled',
		receiptNumber: settled.receiptNumber,
		money: { gross: 120000, refunded: 0, net: 120000, owed: 0, surplus: 0 },
	});
	const payments = await t.run((ctx) =>
		ctx.db.query('appointmentPayments').withIndex('by_appointmentId_and_recordedAt', (q) => q.eq('appointmentId', appointmentId)).take(10),
	);
	expect(payments.map((p) => ({ kind: p.kind, origin: p.origin, method: p.method, amount: p.amount }))).toEqual([
		{ kind: 'deposit', origin: 'online', method: 'stripe', amount: 30000 },
		{ kind: 'balance', origin: 'online', method: 'stripe', amount: 90000 },
	]);
	expect(await t.run(async (ctx) => visitRecognizedRevenue(ctx, (await ctx.db.get(appointmentId))!))).toBe(
		120000 - includedServiceVat(120000),
	);

	// Audit history must never leak the guest access token.
	const audit = await t.run((ctx) =>
		ctx.db.query('recordChanges').withIndex('by_entityType_and_entityId_and_recordedAt', (q) => q.eq('entityType', 'appointment').eq('entityId', appointmentId)).take(50),
	);
	expect(JSON.stringify(audit)).not.toContain(accessToken);
});

it('keeps mixed fixed vs ranged duration options and package entitlements working cleanly on the same service', async () => {
	const t = convexTest(schema, modules);
	const admin = await asTestOwner(t, { emailVerified: true, email: 'manager@example.com', tokenIdentifier: 'owner' });
	const staffId = await admin.mutation(api.services.commands.createStaff.createStaff, {
		name: 'Mali', role: 'Therapist', color: '#0f766e', workingHours: HOURS, breaks: [],
	});
	const serviceId = await admin.mutation(api.services.commands.createService.createService, {
		slug: 'mixed-massage',
		name: 'Mixed Massage',
		description: 'Fixed 60 min or ranged 90 min',
		category: 'Wellness',
		bufferMin: 15,
		currency: 'THB',
		staffIds: [staffId],
		defaultDurationMin: 60,
		options: [
			{ durationMin: 60, price: 80000 },
			{ durationMin: 90, price: 90000, rangedPrice: MASSAGE_RANGE },
		],
	});

	// 1) Fixed 60-min option retains normal fixed booking and desk payment flow with no deposit hold.
	const fixed = await admin.mutation(api.services.commands.createAppointment.createAppointment, {
		serviceId, staffId, durationMin: 60, start: localDateTimeUtc(DATE, '09:00'), guestName: 'Fixed Guest', guestPhone: '+66810000001',
	});
	expect(fixed.rangeOffer).toBeUndefined();
	expect(fixed.holdExpiresAt).toBeUndefined();
	expect(await t.query(api.services.payments.stripe.getForGuestPay, {
		appointmentId: fixed.appointmentId, accessToken: fixed.accessToken,
	})).toMatchObject({ payState: 'not_payable', money: { owed: 80000, depositDue: 0 } });
	await expect(t.action(api.services.payments.stripe.createCheckout, {
		appointmentId: fixed.appointmentId, accessToken: fixed.accessToken,
	})).rejects.toThrow('does not require online payment');
	await admin.mutation(api.services.commands.markAppointmentPaid.markAppointmentPaid, {
		appointmentId: fixed.appointmentId, expectedRevision: 0, method: 'cash', idempotencyKey: 'fixed-desk-pay',
	});
	expect(await t.run((ctx) => ctx.db.get(fixed.appointmentId))).toMatchObject({ paymentStatus: 'paid', amountPaid: 80000, price: 80000 });

	// 2) Ranged 90-min option on the same service supports desk deposit → finalize → desk balance.
	const ranged = await admin.mutation(api.services.commands.createAppointment.createAppointment, {
		serviceId, staffId, durationMin: 90, start: localDateTimeUtc(DATE, '11:00'), guestName: 'Ranged Guest', guestPhone: '+66810000002',
	});
	expect(ranged.rangeOffer).toMatchObject({ durationMin: 90, minimum: 90000, maximum: 120000, dueNow: 30000 });
	await expect(t.mutation(api.services.commands.recordAppointmentDeposit.recordAppointmentDeposit, {
		appointmentId: ranged.appointmentId, expectedRevision: 0, offerVersion: ranged.rangeOffer!.version,
		method: 'cash', idempotencyKey: 'unauth-dep',
	})).rejects.toThrow('Not authenticated');
	await expect(admin.mutation(api.services.commands.recordAppointmentDeposit.recordAppointmentDeposit, {
		appointmentId: ranged.appointmentId, expectedRevision: 0, offerVersion: 'stale-version',
		method: 'cash', idempotencyKey: 'stale-dep',
	})).rejects.toThrow('pricing range or conditions changed');

	const deskDepArgs = {
		appointmentId: ranged.appointmentId, expectedRevision: 0, offerVersion: ranged.rangeOffer!.version,
		locale: 'th', method: 'cash' as const, idempotencyKey: 'desk-dep-1',
	};
	const dep1 = await admin.mutation(api.services.commands.recordAppointmentDeposit.recordAppointmentDeposit, deskDepArgs);
	expect(dep1.replayed).toBe(false);
	expect(await admin.mutation(api.services.commands.recordAppointmentDeposit.recordAppointmentDeposit, deskDepArgs)).toEqual({
		paymentId: dep1.paymentId, replayed: true,
	});
	await admin.mutation(api.services.commands.finalizeAppointmentRange.finalizeAppointmentRange, {
		appointmentId: ranged.appointmentId, expectedRevision: 1, offerVersion: ranged.rangeOffer!.version,
		price: 105000, condition: 'Aromatherapy oil',
	});
	await admin.mutation(api.services.commands.markAppointmentPaid.markAppointmentPaid, {
		appointmentId: ranged.appointmentId, expectedRevision: 2, method: 'promptpay', idempotencyKey: 'desk-bal-1',
	});
	expect(await t.run((ctx) => ctx.db.get(ranged.appointmentId))).toMatchObject({
		paymentStatus: 'paid', amountPaid: 105000, price: 105000,
	});

	// Money given back tells the guest nothing.
	const told = await sendingOn(t);
	const payments = await t.run((ctx) => ctx.db.query('appointmentPayments').collect());
	const paymentId = payments.find((row) => row.appointmentId === ranged.appointmentId && row._id !== dep1.paymentId)!._id;
	await admin.mutation(api.services.commands.refundAppointment.refundAppointment, {
		paymentId,
		appointmentId: ranged.appointmentId, expectedRevision: (await t.run((ctx) => ctx.db.get(ranged.appointmentId)))!.revision, amount: 75000, currency: 'THB',
		method: 'cash', reason: 'Sample refund', idempotencyKey: 'desk-refund-1',
	});
	expect((await t.run((ctx) => ctx.db.get(ranged.appointmentId)))!.amountRefunded).toBeGreaterThan(0);
	expect(await told()).toEqual([]);

	// 3) Package-covered ranged appointment requires no second deposit, never expires, and can complete directly.
	const covered = await admin.mutation(api.services.commands.createAppointment.createAppointment, {
		serviceId, staffId, durationMin: 90, start: localDateTimeUtc(DATE, '13:00'), guestName: 'Member Guest', guestPhone: '+66810000003',
	});
	await t.run(async (ctx) => {
		const actor = 'manager@example.com';
		const branchId = await seedTestBranch(ctx, 'main');
		const settings = resolveCommerceSettings(null);
		const customerId = await ctx.db.insert('customers', {
			name: 'Member Guest', phone: '+66810000003', phoneDigits: '66810000003', createdBy: actor, createdAt: NOW, updatedAt: NOW,
		});
		const orderId = await ctx.db.insert('orders', {
			orderNumber: 1, receiptNumber: 1, status: 'paid', paidAt: NOW, currency: 'THB', customerId,
			itemCount: 1, total: 500000, due: 0, hasItems: true, revision: 0,
			createdAt: NOW, updatedAt: NOW, createdBy: actor,
		});
		const lineId = await ctx.db.insert('orderLines', {
			orderId, kind: 'service', serviceId, name: 'Massage Pack', qty: 1, unitPrice: 500000, catalogUnitPrice: 500000, currency: 'THB',
			createdAt: NOW,
		});
		const packageId = await ctx.db.insert('packages', { name: 'Massage Pack', status: 'active', sort: 0, revision: 0 });
		const packageVersionId = await ctx.db.insert('packageVersions', {
			packageId, version: 1, name: 'Massage Pack', price: 500000, validityDays: 180, allowTransfer: true,
			contents: [{ kind: 'session', contentKey: 'massage', units: 5, serviceIds: [serviceId] }],
			estimatedSplit: [{ contentKey: 'massage', amount: 500000 }],
		});
		const grantId = await ctx.db.insert('sessionGrants', {
			orderId, lineId, contentKey: 'massage', branchId, packageVersionId, ownerId: customerId,
			total: 5, used: 1, paidUnits: 5, goodwillUnits: 0, returnedUnits: 0, paidShare: 100000,
			expiresAt: NOW + 180 * 86_400_000,
			issuedTerms: { expiresAt: NOW + 180 * 86_400_000, serviceIds: [serviceId], allowTransfer: true },
			settingsRevision: settings.revision,
			terms: {
				preserveExpiredPackageValue: true, unusedFullRefundDays: 7, refundDueDays: { cashOrTransfer: 15, card: 45 },
				packageValidityDays: 180, voucherValidityDays: 365, allowSessionTransfer: true,
				packageSplit: 'voucherFaceValue', packageVatTiming: 'atSale', pointsVatTreatment: 'discount', pointsExpiryMonths: 12,
			},
			grantServiceIds: [], revision: 0,
		});
		const useId = await ctx.db.insert('sessionUses', {
			grantId, kind: 'use', bucket: 'paid', sourceKey: `use-${covered.appointmentId}`,
			before: { paid: 5, goodwill: 0 }, after: { paid: 4, goodwill: 0 },
			guestFact: 'Used 1 massage session', actor, createdAt: NOW,
			activeAppointmentId: covered.appointmentId, lineId, serviceId, beneficiaryId: customerId,
		});
		await ctx.db.patch(covered.appointmentId, { attendeeId: customerId, coverage: { grantId, useId, priceBefore: 90000 } });
	});
	expect(await t.query(api.services.payments.stripe.getForGuestPay, {
		appointmentId: covered.appointmentId, accessToken: covered.accessToken,
	})).toMatchObject({ payState: 'settled', money: { depositDue: 0, owed: 0 } });
	await expect(admin.mutation(api.services.commands.recordAppointmentDeposit.recordAppointmentDeposit, {
		appointmentId: covered.appointmentId, expectedRevision: 0, offerVersion: covered.rangeOffer!.version,
		method: 'cash', idempotencyKey: 'pkg-no-dep',
	})).rejects.toThrow('package entitlement');
	await expect(t.action(api.services.payments.stripe.createCheckout, {
		appointmentId: covered.appointmentId, accessToken: covered.accessToken,
	})).rejects.toThrow('does not require online payment');
	vi.setSystemTime(covered.holdExpiresAt! + 1000);
	expect(await t.mutation(internal.services.maintenance.expireAppointmentHold, { appointmentId: covered.appointmentId })).toBe(false);
	await admin.mutation(api.services.commands.updateAppointmentStatus.updateAppointmentStatus, {
		appointmentId: covered.appointmentId, status: 'completed',
	});
	expect((await t.run((ctx) => ctx.db.get(covered.appointmentId)))?.status).toBe('completed');
});

it('handles slot races, hold expiry, delayed Stripe recovery on free slots, and capture review when reassigned', async () => {
	const { t, admin, createAppointment, guestPay, read } = await setup();
	// What guests are told: nothing for a hold or its expiry, a confirmation when a capture books it.
	const told = await sendingOn(t);

	// 1) Two guests competing for the last slot cannot both hold it; unpaid hold expiry releases it.
	const first = await createAppointment(SLOT_START, { guestName: 'Guest A' });
	await expect(createAppointment(SLOT_START, { guestName: 'Guest B' })).rejects.toThrow('That time was just taken');

	vi.setSystemTime(first.holdExpiresAt! + 1);
	expect(await t.mutation(internal.services.maintenance.expirePendingHolds, {})).toBe(1);
	expect(await read(first.appointmentId)).toMatchObject({ status: 'cancelled', cancelledBy: 'system:expiry' });
	expect(await guestPay(first.appointmentId, first.accessToken)).toMatchObject({ payState: 'expired' });
	await expect(t.action(api.services.payments.stripe.createCheckout, {
		appointmentId: first.appointmentId, accessToken: first.accessToken,
		rangeReview: { version: first.rangeOffer!.version, locale: 'en' },
	})).rejects.toThrow('no longer payable');

	// 2) Delayed Stripe deposit webhook after checkout expiry recovers the booking if the slot is still free.
	const second = await createAppointment(SLOT_START, { guestName: 'Guest B' });
	mockStripeCheckout('cs_late_free');
	await t.action(api.services.payments.stripe.createCheckout, {
		appointmentId: second.appointmentId, accessToken: second.accessToken,
		rangeReview: { version: second.rangeOffer!.version, locale: 'en' },
	});
	const secondExpiresAt = (await read(second.appointmentId))!.stripeCheckoutExpiresAt!;
	vi.setSystemTime(secondExpiresAt + 1000);
	expect((await postSignedWebhook(t, {
		id: 'evt_exp_free',
		created: Math.floor(Date.now() / 1000),
		type: 'checkout.session.expired',
		data: { object: { id: 'cs_late_free', client_reference_id: second.appointmentId, metadata: { entityType: 'appointment', appointmentId: second.appointmentId } } },
	})).status).toBe(200);
	expect(await read(second.appointmentId)).toMatchObject({ status: 'cancelled', cancelledBy: 'system:stripe' });
	expect(await told()).toEqual([]);

	expect((await postSignedWebhook(t, {
		id: 'evt_late_free_paid',
		created: Math.floor(Date.now() / 1000),
		type: 'checkout.session.completed',
		data: {
			object: {
				id: 'cs_late_free', client_reference_id: second.appointmentId,
				metadata: { entityType: 'appointment', appointmentId: second.appointmentId },
				payment_status: 'paid', amount_total: 30000, currency: 'thb', payment_intent: 'pi_late_free',
			},
		},
	})).status).toBe(200);
	expect(await read(second.appointmentId)).toMatchObject({ status: 'booked', amountPaid: 30000 });
	expect(await told()).toEqual([`booked due ${SLOT_START}`]);

	// 3) Delayed Stripe deposit webhook after slot reassignment preserves the new guest and logs one capture review.
	const laterSlot = localDateTimeUtc(DATE, '13:00');
	const guestC = await createAppointment(laterSlot, { guestName: 'Guest C' });
	mockStripeCheckout('cs_late_taken');
	await t.action(api.services.payments.stripe.createCheckout, {
		appointmentId: guestC.appointmentId, accessToken: guestC.accessToken,
		rangeReview: { version: guestC.rangeOffer!.version, locale: 'en' },
	});
	vi.setSystemTime((await read(guestC.appointmentId))!.stripeCheckoutExpiresAt! + 1000);
	// Older sweeps could clear the indexed expiry after an unpaid visit was marked arrived.
	// The provider expiry webhook has not run yet.
	await t.run(ctx => ctx.db.patch(guestC.appointmentId, { status: 'arrived', holdExpiresAt: undefined }));

	const replacement = await createAppointment(laterSlot, { guestName: 'Guest D' });
	const lateTakenEvent = {
		id: 'evt_late_taken_paid',
		created: Math.floor(Date.now() / 1000),
		type: 'checkout.session.completed',
		data: {
			object: {
				id: 'cs_late_taken', client_reference_id: guestC.appointmentId,
				metadata: { entityType: 'appointment', appointmentId: guestC.appointmentId },
				payment_status: 'paid', amount_total: 30000, currency: 'thb', payment_intent: 'pi_late_taken',
			},
		},
	};
	expect((await postSignedWebhook(t, lateTakenEvent)).status).toBe(200);
	expect((await postSignedWebhook(t, lateTakenEvent)).status).toBe(200);

	expect(await read(guestC.appointmentId)).toMatchObject({ status: 'arrived', amountPaid: 0 });
	expect(await read(replacement.appointmentId)).toMatchObject({ status: 'booked', guestName: 'Guest D' });
	// A capture that books nothing, and the unpaid replacement hold, tell nobody.
	expect(await told()).toEqual([`booked due ${SLOT_START}`]);

	// Access control and admin reconciliation on capture reviews.
	await expect(t.query(api.services.payments.stripe.pendingCaptureReviews, {
		paginationOpts: { numItems: 10, cursor: null },
	})).rejects.toThrow('Not authenticated');
	const openReviews = await admin.query(api.services.payments.stripe.pendingCaptureReviews, {
		paginationOpts: { numItems: 10, cursor: null },
	});
	expect(openReviews.page).toHaveLength(1);
	expect(openReviews.page[0]).toMatchObject({
		sessionId: 'cs_late_taken',
		paymentIntentId: 'pi_late_taken',
		amount: 30000,
		status: 'open',
		reason: expect.stringContaining('reassigned'),
	});
	await expect(t.mutation(api.services.payments.stripe.resolveCaptureReview, {
		id: openReviews.page[0]._id, resolution: 'Refunded in Stripe',
	})).rejects.toThrow('Not authenticated');
	await admin.mutation(api.services.payments.stripe.resolveCaptureReview, {
		id: openReviews.page[0]._id, resolution: 'Refunded in Stripe and emailed guest',
	});
	await admin.mutation(api.services.payments.stripe.resolveCaptureReview, {
		id: openReviews.page[0]._id, resolution: 'Refunded in Stripe and emailed guest',
	});
	await expect(admin.mutation(api.services.payments.stripe.resolveCaptureReview, {
		id: openReviews.page[0]._id, resolution: 'Different note',
	})).rejects.toThrow('already closed');
	expect((await admin.query(api.services.payments.stripe.pendingCaptureReviews, {
		paginationOpts: { numItems: 10, cursor: null },
	})).page).toHaveLength(0);
});

it.each([10000, 90000])('settles zero-balance finalization immediately and refunds post-settlement discount surplus through the original Stripe payment (discount %i)', async discount => {
	const fullDepositRange = { ...MASSAGE_RANGE, deposit: 90000 };
	const { t, admin, createAppointment, guestPay, read } = await setup(fullDepositRange);
	const { appointmentId, accessToken, rangeOffer } = await createAppointment();

	mockStripeCheckout('cs_dep_900');
	await t.action(api.services.payments.stripe.createCheckout, {
		appointmentId, accessToken, rangeReview: { version: rangeOffer!.version, locale: 'en' },
	});
	expect((await postSignedWebhook(t, {
		id: 'evt_dep_900',
		created: Math.floor(Date.now() / 1000),
		type: 'checkout.session.completed',
		data: {
			object: {
				id: 'cs_dep_900', client_reference_id: appointmentId,
				metadata: { entityType: 'appointment', appointmentId },
				payment_status: 'paid', amount_total: 90000, currency: 'thb', payment_intent: 'pi_dep_900',
			},
		},
	})).status).toBe(200);

	// Finalizing at the 900 THB lower endpoint leaves zero due and issues the settled receipt immediately.
	const revAfterDeposit = (await read(appointmentId))!.revision!;
	const zeroResult = await admin.mutation(api.services.commands.finalizeAppointmentRange.finalizeAppointmentRange, {
		appointmentId, expectedRevision: revAfterDeposit, offerVersion: rangeOffer!.version,
		price: 90000, condition: 'Standard oil',
	});
	expect(zeroResult).toEqual({ settled: true, finalTotal: 90000, owed: 0, surplus: 0, replayed: false });
	expect(await read(appointmentId)).toMatchObject({
		paymentStatus: 'paid', price: 90000, amountPaid: 90000, receiptVatShare: includedServiceVat(90000),
	});
	expect((await read(appointmentId))!.receiptNumber).toMatch(/^SREC-/);

	// Changing unit price after settlement is rejected, while a subsequent discount creates an equal surplus.
	const revAfterSettle = (await read(appointmentId))!.revision!;
	await expect(admin.mutation(api.services.commands.finalizeAppointmentRange.finalizeAppointmentRange, {
		appointmentId, expectedRevision: revAfterSettle, offerVersion: rangeOffer!.version,
		price: 100000, condition: 'Standard oil',
	})).rejects.toThrow('already settled');
	const surplusResult = await admin.mutation(api.services.commands.finalizeAppointmentRange.finalizeAppointmentRange, {
		appointmentId, expectedRevision: revAfterSettle, offerVersion: rangeOffer!.version,
		price: 90000, discount, condition: 'Standard oil · loyalty discount',
	});
	expect(surplusResult).toEqual({ settled: true, finalTotal: 90000 - discount, owed: 0, surplus: discount, replayed: false });
	expect(await guestPay(appointmentId, accessToken)).toMatchObject({
		payState: 'settled',
		finalTotal: 90000 - discount,
		money: { gross: 90000, refunded: 0, net: 90000, owed: 0, surplus: discount },
	});

	// Signed charge.refunded returns the surplus through the original Stripe payment once.
	const surplusRefundEvent = {
		id: 'evt_surplus_100',
		created: Math.floor(Date.now() / 1000),
		type: 'charge.refunded',
		data: {
			object: {
				id: 'ch_dep_900',
				payment_intent: 'pi_dep_900',
				amount: 90000,
				amount_refunded: discount,
				currency: 'thb',
				refunds: { data: [{ id: 're_surplus_100', amount: discount, currency: 'thb', status: 'succeeded' }] },
			},
		},
	};
	expect((await postSignedWebhook(t, surplusRefundEvent)).status).toBe(200);
	expect((await postSignedWebhook(t, surplusRefundEvent)).status).toBe(200);
	expect(await guestPay(appointmentId, accessToken)).toMatchObject({
		payState: 'settled',
		paymentStatus: 'paid',
		money: { gross: 90000, refunded: discount, net: 90000 - discount, owed: 0, surplus: 0 },
		refunds: [{ amount: discount, method: 'stripe', status: 'confirmed' }],
	});
});

it('keeps a fully discounted service receipt settled after returning its cash deposit', async () => {
	const { admin, createAppointment, guestPay } = await setup(MASSAGE_RANGE);
	const { appointmentId, rangeOffer, accessToken } = await createAppointment();
	const deposit = await admin.mutation(api.services.commands.recordAppointmentDeposit.recordAppointmentDeposit, {
		appointmentId, expectedRevision: 0, offerVersion: rangeOffer!.version, method: 'cash', idempotencyKey: 'zero-total-deposit',
	});
	await admin.mutation(api.services.commands.finalizeAppointmentRange.finalizeAppointmentRange, {
		appointmentId, expectedRevision: 1, offerVersion: rangeOffer!.version, price: 90000, discount: 90000, condition: 'Standard oil',
	});
	await admin.mutation(api.services.commands.refundAppointment.refundAppointment, {
		appointmentId, expectedRevision: 2, amount: 30000, currency: 'THB', paymentId: deposit.paymentId,
		method: 'cash', reason: 'Return surplus after full discount', idempotencyKey: 'zero-total-refund',
	});
	expect(await guestPay(appointmentId, accessToken)).toMatchObject({
		payState: 'settled', paymentStatus: 'paid', finalTotal: 0,
		money: { gross: 30000, refunded: 30000, net: 0, owed: 0, surplus: 0 },
	});
});

it('handles manual vs online cancellation refunds, pending Stripe provider tracking, evidence linking, and partial/full signed refund webhooks', async () => {
	const { t, admin, createAppointment, guestPay, read } = await setup({
		...MASSAGE_RANGE,
		cancellationPolicy: 'Guest cancellations within 24 hours receive a 50% deposit refund; resort cancellations receive 100%.',
	});

	// 1) Desk cash deposit + business cancellation: frees slot, rejects pendingProvider on cash, refunds cash once.
	const deskAppt = await createAppointment(localDateTimeUtc(DATE, '09:00'), { guestName: 'Desk Cancel' });
	const deskDep = await admin.mutation(api.services.commands.recordAppointmentDeposit.recordAppointmentDeposit, {
		appointmentId: deskAppt.appointmentId, expectedRevision: 0, offerVersion: deskAppt.rangeOffer!.version,
		method: 'cash', idempotencyKey: 'desk-cancel-dep',
	});
	await admin.mutation(api.services.commands.cancelAppointment.cancelAppointment, {
		appointmentId: deskAppt.appointmentId, expectedRevision: 1, reason: 'Business cancellation: therapist unavailable',
	});
	// Slot is immediately released for another guest.
	await expect(createAppointment(localDateTimeUtc(DATE, '09:00'), { guestName: 'Replacement' })).resolves.toHaveProperty('appointmentId');
	await expect(admin.mutation(api.services.commands.refundAppointment.refundAppointment, {
		appointmentId: deskAppt.appointmentId, expectedRevision: 2, amount: 30000, currency: 'THB',
		method: 'stripe', pendingProvider: true, paymentId: deskDep.paymentId,
		reason: 'Cannot mark cash as pending Stripe', idempotencyKey: 'bad-pending-cash',
	})).rejects.toThrow('online Stripe source payment');
	const cashRefund = await admin.mutation(api.services.commands.refundAppointment.refundAppointment, {
		appointmentId: deskAppt.appointmentId, expectedRevision: 2, amount: 30000, currency: 'THB',
		method: 'cash', paymentId: deskDep.paymentId, reason: 'Business cancellation full deposit refund', idempotencyKey: 'desk-cash-refund',
	});
	expect(await admin.mutation(api.services.commands.refundAppointment.refundAppointment, {
		appointmentId: deskAppt.appointmentId, expectedRevision: 2, amount: 30000, currency: 'THB',
		method: 'cash', paymentId: deskDep.paymentId, reason: 'Business cancellation full deposit refund', idempotencyKey: 'desk-cash-refund',
	})).toEqual({ refundId: cashRefund.refundId, replayed: true });
	expect(await read(deskAppt.appointmentId)).toMatchObject({ status: 'cancelled', paymentStatus: 'refunded', amountRefunded: 30000 });

	// 2) Online Stripe deposit + business cancellation: pending provider refund → link actual charge/refund IDs → signed charge.refunded confirms once.
	const onlineBiz = await createAppointment(localDateTimeUtc(DATE, '11:00'), { guestName: 'Online Biz Cancel' });
	mockStripeCheckout('cs_biz_cancel');
	await t.action(api.services.payments.stripe.createCheckout, {
		appointmentId: onlineBiz.appointmentId, accessToken: onlineBiz.accessToken,
		rangeReview: { version: onlineBiz.rangeOffer!.version, locale: 'en' },
	});
	expect((await postSignedWebhook(t, {
		id: 'evt_biz_paid',
		created: Math.floor(Date.now() / 1000),
		type: 'checkout.session.completed',
		data: {
			object: {
				id: 'cs_biz_cancel', client_reference_id: onlineBiz.appointmentId,
				metadata: { entityType: 'appointment', appointmentId: onlineBiz.appointmentId },
				payment_status: 'paid', amount_total: 30000, currency: 'thb', payment_intent: 'pi_biz_cancel',
			},
		},
	})).status).toBe(200);
	const bizPayment = (await t.run((ctx) =>
		ctx.db.query('appointmentPayments').withIndex('by_appointmentId_and_recordedAt', (q) => q.eq('appointmentId', onlineBiz.appointmentId)).unique(),
	))!;
	await admin.mutation(api.services.commands.cancelAppointment.cancelAppointment, {
		appointmentId: onlineBiz.appointmentId, expectedRevision: (await read(onlineBiz.appointmentId))!.revision!,
		reason: 'Business cancellation',
	});
	const pendingRefund = await admin.mutation(api.services.commands.refundAppointment.refundAppointment, {
		appointmentId: onlineBiz.appointmentId,
		expectedRevision: (await read(onlineBiz.appointmentId))!.revision!,
		amount: 30000,
		currency: 'THB',
		method: 'stripe',
		pendingProvider: true,
		paymentId: bizPayment._id,
		reason: 'Full deposit refund issued via Stripe dashboard',
		idempotencyKey: 'biz-pending-stripe-refund',
	});
	expect(await guestPay(onlineBiz.appointmentId, onlineBiz.accessToken)).toMatchObject({
		payState: 'refunded',
		refunds: [{ amount: 30000, method: 'stripe', status: 'pending' }],
	});

	// Webhook fails closed (500) until the manual/pending Stripe refund is linked to real provider IDs.
	const bizRefundEvent = {
		id: 'evt_bizRefunded1',
		created: Math.floor(Date.now() / 1000),
		type: 'charge.refunded',
		data: {
			object: {
				id: 'ch_bizCancel1',
				payment_intent: 'pi_biz_cancel',
				amount: 30000,
				amount_refunded: 30000,
				currency: 'thb',
				refunds: { data: [{ id: 're_bizCancel1', amount: 30000, currency: 'thb', status: 'succeeded' }] },
			},
		},
	};
	expect((await postSignedWebhook(t, bizRefundEvent)).status).toBe(500);

	const linkArgs = {
		appointmentId: onlineBiz.appointmentId,
		refundId: pendingRefund.refundId,
		expectedRevision: (await read(onlineBiz.appointmentId))!.revision!,
		chargeId: 'ch_bizCancel1',
		providerRefundId: 're_bizCancel1',
	};
	await expect(t.mutation(api.services.payments.stripe.linkRecordedStripeRefund, linkArgs)).rejects.toThrow('Not authenticated');
	await admin.mutation(api.services.payments.stripe.linkRecordedStripeRefund, linkArgs);
	// Idempotent retry after linking succeeds without error.
	await admin.mutation(api.services.payments.stripe.linkRecordedStripeRefund, linkArgs);

	// Mismatched provider evidence is rejected (500), while matching signed webhook confirms without double-counting.
	expect((await postSignedWebhook(t, {
		...bizRefundEvent,
		id: 'evt_bizMismatch1',
		data: {
			object: {
				...bizRefundEvent.data.object,
				refunds: { data: [{ id: 're_bizCancel1', amount: 15000, currency: 'thb', status: 'succeeded' }] },
			},
		},
	})).status).toBe(500);

	expect((await postSignedWebhook(t, bizRefundEvent)).status).toBe(200);
	expect((await postSignedWebhook(t, bizRefundEvent)).status).toBe(200);
	expect(await read(onlineBiz.appointmentId)).toMatchObject({ amountPaid: 30000, amountRefunded: 30000, paymentStatus: 'refunded' });
	const bizRefunds = await t.run((ctx) =>
		ctx.db.query('appointmentRefunds').withIndex('by_appointmentId_and_recordedAt', (q) => q.eq('appointmentId', onlineBiz.appointmentId)).take(5),
	);
	expect(bizRefunds).toHaveLength(1);
	expect(bizRefunds[0]).toMatchObject({
		amount: 30000,
		status: 'confirmed',
		providerChargeId: 'ch_bizCancel1',
		providerRefundId: 're_bizCancel1',
		providerEventId: 'evt_bizRefunded1',
	});

	// 3) Online Stripe deposit + guest cancellation (partial policy refund via signed webhook, out-of-order replay, then remainder).
	const onlineGuest = await createAppointment(localDateTimeUtc(DATE, '13:00'), { guestName: 'Online Guest Cancel' });
	mockStripeCheckout('cs_guest_cancel');
	await t.action(api.services.payments.stripe.createCheckout, {
		appointmentId: onlineGuest.appointmentId, accessToken: onlineGuest.accessToken,
		rangeReview: { version: onlineGuest.rangeOffer!.version, locale: 'en' },
	});
	expect((await postSignedWebhook(t, {
		id: 'evt_guest_paid',
		created: Math.floor(Date.now() / 1000),
		type: 'checkout.session.completed',
		data: {
			object: {
				id: 'cs_guest_cancel', client_reference_id: onlineGuest.appointmentId,
				metadata: { entityType: 'appointment', appointmentId: onlineGuest.appointmentId },
				payment_status: 'paid', amount_total: 30000, currency: 'thb', payment_intent: 'pi_guest_cancel',
			},
		},
	})).status).toBe(200);
	await admin.mutation(api.services.commands.cancelAppointment.cancelAppointment, {
		appointmentId: onlineGuest.appointmentId, expectedRevision: (await read(onlineGuest.appointmentId))!.revision!,
		reason: 'Guest cancelled within 24h (50% policy)',
	});
	// 50% partial refund (150 THB) with charge.metadata routing.
	expect((await postSignedWebhook(t, {
		id: 'evt_guest_ref_150',
		created: Math.floor(Date.now() / 1000),
		type: 'charge.refunded',
		data: {
			object: {
				id: 'ch_guest_cancel',
				payment_intent: 'pi_guest_cancel',
				metadata: { entityType: 'appointment', appointmentId: onlineGuest.appointmentId },
				amount: 30000,
				amount_refunded: 15000,
				currency: 'thb',
				refunds: { data: [{ id: 're_guest_150', amount: 15000, currency: 'thb', status: 'succeeded' }] },
			},
		},
	})).status).toBe(200);
	expect(await read(onlineGuest.appointmentId)).toMatchObject({ amountPaid: 30000, amountRefunded: 15000, paymentStatus: 'unpaid' });

	// Out-of-order lower cumulative event is ignored.
	expect((await postSignedWebhook(t, {
		id: 'evt_guest_ref_old',
		created: Math.floor(Date.now() / 1000),
		type: 'charge.refunded',
		data: {
			object: {
				id: 'ch_guest_cancel', payment_intent: 'pi_guest_cancel',
				amount: 30000, amount_refunded: 10000, currency: 'thb', refunds: { data: [] },
			},
		},
	})).status).toBe(200);
	expect((await read(onlineGuest.appointmentId))!.amountRefunded).toBe(15000);

	// Goodwill remainder (300 THB cumulative) records only the 150 THB delta and marks appointment refunded.
	expect((await postSignedWebhook(t, {
		id: 'evt_guest_ref_300',
		created: Math.floor(Date.now() / 1000),
		type: 'charge.refunded',
		data: {
			object: {
				id: 'ch_guest_cancel', payment_intent: 'pi_guest_cancel',
				amount: 30000, amount_refunded: 30000, currency: 'thb',
				refunds: { data: [{ id: 're_guest_150', amount: 15000, currency: 'thb', status: 'succeeded' }, { id: 're_guest_300', amount: 15000, currency: 'thb', status: 'succeeded' }] },
			},
		},
	})).status).toBe(200);
	expect(await read(onlineGuest.appointmentId)).toMatchObject({ amountPaid: 30000, amountRefunded: 30000, paymentStatus: 'refunded' });
	const guestRefunds = await t.run((ctx) =>
		ctx.db.query('appointmentRefunds').withIndex('by_appointmentId_and_recordedAt', (q) => q.eq('appointmentId', onlineGuest.appointmentId)).take(5),
	);
	expect(guestRefunds.map((r) => r.amount)).toEqual([15000, 15000]);
});

it('sends usable guest payment links through ranged service concierge while keeping fixed concierge bookings pay-at-resort', async () => {
	const { t, admin, staffId, guestPay, read } = await setup();
	await admin.mutation(api.services.commands.createService.createService, {
		slug: 'thai-fixed',
		name: 'Thai Fixed Massage',
		description: 'Traditional Thai massage',
		category: 'Wellness',
		durationMin: 60,
		bufferMin: 15,
		price: 80000,
		currency: 'THB',
		staffIds: [staffId],
	});
	const sessionId = await t.run((ctx) => ctx.db.insert('conversations', {
		guestTokenHash: fixtureGuestTokenHash,
		channel: 'web',
		visitorId: 'web-guest-1',
		visitorName: 'Nadia',
		visitorPhone: '+66899998888',
		createdAt: NOW,
	}));

	// 1) Ranged service availability exposes structured bounds, deposit, conditions and cancellation policy.
	const avail = await t.query(internal.services.serviceBookings.checkServiceAvailability, {
		serviceSlug: 'aroma-massage', date: DATE, time: '10:00', durationMin: 60,
	});
	expect(avail).toMatchObject({
		available: true,
		pricingMode: 'range',
		currency: 'THB',
		minimum: 90000,
		maximum: 120000,
		deposit: 30000,
		dueNow: 30000,
		conditions: MASSAGE_RANGE.conditions,
		cancellationPolicy: DEFAULT_RANGE_CANCELLATION,
	});

	// 2) Prepare and present tool result (baht formatting, no offerVersion leak, deposit readback instruction).
	const prepared = await t.mutation(internal.services.serviceBookings.prepareChatServiceBooking, {
		sessionId, serviceSlug: 'aroma-massage', durationMin: 60, date: DATE, time: '10:00',
		guestName: 'Nadia', guestPhone: '+66899998888',
	});
	const presentedPrep = JSON.parse(presentMutationToolResult({ name: 'prepare_service_booking', result: prepared }, 'https://example.com')) as Record<string, unknown>;
	expect(presentedPrep).toMatchObject({
		pricingMode: 'range',
		minimum: 900,
		maximum: 1200,
		deposit: 300,
		dueNow: 300,
		conditions: MASSAGE_RANGE.conditions,
	});
	expect(presentedPrep).not.toHaveProperty('offerVersion');
	expect(String(presentedPrep.next)).toContain('deposit payment link');

	// 3) Confirm ranged service booking → returns a real, usable guest paymentUrl.
	const confirmed = await t.mutation(internal.services.serviceBookings.confirmChatServiceBooking, { sessionId });
	const presentedConfirm = JSON.parse(presentMutationToolResult({ name: 'confirm_service_booking', result: confirmed }, 'https://example.com')) as Record<string, unknown>;
	expect(presentedConfirm).toMatchObject({
		status: 'pending_deposit',
		pricingMode: 'range',
		minimum: 900,
		maximum: 1200,
		deposit: 300,
		dueNow: 300,
	});
	const paymentUrl = new URL(String(presentedConfirm.paymentUrl));
	expect(paymentUrl.origin).toBe('https://example.com');
	expect(paymentUrl.pathname).toBe('/booking/pay');
	const appointmentId = paymentUrl.searchParams.get('appointmentId') as Id<'appointments'>;
	const token = paymentUrl.searchParams.get('token')!;
	expect(appointmentId).toBeTruthy();
	expect(token).toBeTruthy();

	// Opening the concierge paymentUrl directly resolves the guest payment page offer.
	const fromLink = await guestPay(appointmentId, token);
	expect(fromLink).toMatchObject({
		_id: appointmentId,
		payState: 'deposit_payable',
		offer: { minimum: 90000, maximum: 120000, dueNow: 30000, conditions: MASSAGE_RANGE.conditions },
	});

	// Guest booking list includes accessToken while deposit is unpaid, hides it while awaiting final price, and restores it when balance is due.
	const listedUnpaid = await t.query(internal.services.serviceBookings.listChatGuestServiceBookings, { sessionId });
	expect(listedUnpaid[0]).toMatchObject({ appointmentId, accessToken: token, depositPaid: false });

	// Pay deposit via desk or online → chat cancellation is now refused and list omits accessToken until finalized.
	await admin.mutation(api.services.commands.recordAppointmentDeposit.recordAppointmentDeposit, {
		appointmentId, expectedRevision: 0, offerVersion: fromLink!.offer!.version,
		method: 'cash', idempotencyKey: 'concierge-dep',
	});
	const listedAwaiting = await t.query(internal.services.serviceBookings.listChatGuestServiceBookings, { sessionId });
	expect(listedAwaiting[0]).toMatchObject({ appointmentId, depositPaid: true });
	expect(listedAwaiting[0].accessToken).toBeUndefined();
	await expect(t.mutation(internal.services.serviceBookings.cancelChatServiceBooking, {
		sessionId, reference: fromLink!.confirmationCode, turnStartedAt: Date.now() + 1000,
	})).rejects.toThrow('cannot be cancelled in chat');

	await admin.mutation(api.services.commands.finalizeAppointmentRange.finalizeAppointmentRange, {
		appointmentId, expectedRevision: (await read(appointmentId))!.revision!,
		offerVersion: fromLink!.offer!.version, price: 120000, condition: 'Premium organic oil',
	});
	const listedBalance = await t.query(internal.services.serviceBookings.listChatGuestServiceBookings, { sessionId });
	expect(listedBalance[0].accessToken).toBe(token);

	// 4) Concierge rejects confirming a stale quote if service range changes after prepare.
	await t.mutation(internal.services.serviceBookings.prepareChatServiceBooking, {
		sessionId, serviceSlug: 'aroma-massage', durationMin: 60, date: DATE, time: '12:00',
		guestName: 'Nadia', guestPhone: '+66899998888',
	});
	const aroma = (await t.run((ctx) => ctx.db.query('services').withIndex('by_slug', (q) => q.eq('slug', 'aroma-massage')).unique()))!;
	await admin.mutation(api.services.commands.updateService.updateService, {
		serviceId: aroma._id,
		rangedPrice: { ...MASSAGE_RANGE, conditions: 'Updated oil menu conditions.' },
	});
	expect(await t.mutation(internal.services.serviceBookings.confirmChatServiceBooking, { sessionId })).toMatchObject({
		error: expect.stringContaining('service details changed'),
	});

	// 5) Unpaid ranged hold created in chat can still be cancelled by the guest (2-turn confirmation), freeing the slot.
	await t.mutation(internal.services.serviceBookings.prepareChatServiceBooking, {
		sessionId, serviceSlug: 'aroma-massage', durationMin: 60, date: DATE, time: '12:00',
		guestName: 'Nadia', guestPhone: '+66899998888',
	});
	const unpaidConfirm = await t.mutation(internal.services.serviceBookings.confirmChatServiceBooking, { sessionId });
	if (!('confirmationCode' in unpaidConfirm)) throw new Error('Expected confirmationCode');
	const step1 = await t.mutation(internal.services.serviceBookings.cancelChatServiceBooking, {
		sessionId, reference: unpaidConfirm.confirmationCode, turnStartedAt: Date.now(),
	});
	expect(step1).toMatchObject({ state: 'needs_confirmation' });
	const step2 = await t.mutation(internal.services.serviceBookings.cancelChatServiceBooking, {
		sessionId, reference: unpaidConfirm.confirmationCode, turnStartedAt: Date.now() + 1000,
	});
	expect(step2).toMatchObject({ state: 'cancelled' });
	expect((await read(unpaidConfirm.appointmentId))?.status).toBe('cancelled');

	// 6) Fixed service concierge booking stays pay-at-resort with no paymentUrl.
	const fixedPrep = await t.mutation(internal.services.serviceBookings.prepareChatServiceBooking, {
		sessionId, serviceSlug: 'thai-fixed', durationMin: 60, date: DATE, time: '14:00',
		guestName: 'Nadia', guestPhone: '+66899998888',
	});
	expect(fixedPrep).not.toHaveProperty('pricingMode');
	const fixedConfirm = await t.mutation(internal.services.serviceBookings.confirmChatServiceBooking, { sessionId });
	const presentedFixed = JSON.parse(presentMutationToolResult({ name: 'confirm_service_booking', result: fixedConfirm }, 'https://example.com')) as Record<string, unknown>;
	expect(presentedFixed).not.toHaveProperty('paymentUrl');
	expect(presentedFixed).not.toHaveProperty('status');
	expect(presentedFixed).toMatchObject({ service: 'Thai Fixed Massage', price: 800, currency: 'THB' });
});

it('rejects online Stripe service checkout below the currency minimum', async () => {
	const { t, createAppointment } = await setup({
		minimum: 1000,
		maximum: 2000,
		deposit: 500, // ฿5 is below Stripe THB ฿10 minimum (1000 satang)
		conditions: 'Small add-on range.',
	});
	const { appointmentId, accessToken, rangeOffer } = await createAppointment();
	await expect(t.action(api.services.payments.stripe.createCheckout, {
		appointmentId,
		accessToken,
		rangeReview: { version: rangeOffer!.version, locale: 'en' },
	})).rejects.toThrow('require at least');
});

it('blocks moving the start during an in-flight deposit request or an active balance session', async () => {
	const { t, admin, staffId, createAppointment, read } = await setup();
	const { appointmentId, accessToken, rangeOffer } = await createAppointment();
	const reschedule = api.services.commands.rescheduleAppointment.rescheduleAppointment;
	const newStart = localDateTimeUtc(DATE, '14:00');
	await t.mutation(internal.services.payments.stripe.beginCheckout, {
		appointmentId, accessToken, rangeReview: { version: rangeOffer!.version, locale: 'en' },
		siteUrl: 'https://example.com',
	});
	const financials = await admin.query(api.services.admin.getAppointmentFinancials, { appointmentId });
	expect(financials.depositCheckoutActive).toBe(true);
	expect(financials.payableDepositOffer).toBeUndefined();
	await expect(admin.mutation(reschedule, {
		appointmentId, staffId, start: newStart, expectedRevision: 0,
	})).rejects.toThrow('Online checkout is in progress');
	expect((await read(appointmentId))?.start).toBe(SLOT_START);

	const second = await createAppointment(newStart);
	await admin.mutation(api.services.commands.recordAppointmentDeposit.recordAppointmentDeposit, {
		appointmentId: second.appointmentId, expectedRevision: 0, offerVersion: second.rangeOffer!.version,
		method: 'cash', idempotencyKey: 'reschedule-balance-deposit',
	});
	await admin.mutation(api.services.commands.finalizeAppointmentRange.finalizeAppointmentRange, {
		appointmentId: second.appointmentId, expectedRevision: 1, offerVersion: second.rangeOffer!.version,
		price: 105000, condition: 'Aromatherapy oil',
	});
	mockStripeCheckout('cs_reschedule_balance');
	await t.action(api.services.payments.stripe.createCheckout, {
		appointmentId: second.appointmentId, accessToken: second.accessToken, expectedRevision: 2,
	});
	await expect(admin.mutation(reschedule, {
		appointmentId: second.appointmentId, staffId, start: localDateTimeUtc(DATE, '15:30'), expectedRevision: 2,
	})).rejects.toThrow('Online checkout is in progress');
	expect((await read(second.appointmentId))?.start).toBe(newStart);
});

it('quotes the desk deposit at the current start and catalog terms and saves the accepted disclosure', async () => {
	const { admin, staffId, serviceId, createAppointment, read } = await setup();
	const { appointmentId, rangeOffer } = await createAppointment();
	const finance = () => admin.query(api.services.admin.getAppointmentFinancials, { appointmentId });
	const start = localDateTimeUtc(DATE, '14:00');
	await admin.mutation(api.services.commands.rescheduleAppointment.rescheduleAppointment, {
		appointmentId, staffId, start, expectedRevision: 0,
	});
	await admin.mutation(api.services.commands.updateService.updateService, {
		serviceId, rangedPrice: { ...MASSAGE_RANGE, deposit: 45000, conditions: 'Updated oil options.', cancellationPolicy: 'Full deposit refund.' },
	});
	const quote = await finance();
	expect(quote).toMatchObject({
		money: { depositDue: 45000 },
		payableDepositOffer: { start, dueNow: 45000, conditions: 'Updated oil options.', cancellationPolicy: 'Full deposit refund.' },
	});
	const args = { appointmentId, expectedRevision: quote.revision, method: 'cash' as const, idempotencyKey: 'updated-desk-deposit' };
	const record = api.services.commands.recordAppointmentDeposit.recordAppointmentDeposit;
	await expect(admin.mutation(record, { ...args, offerVersion: rangeOffer!.version })).rejects.toThrow('pricing range or conditions changed');
	await admin.mutation(record, { ...args, offerVersion: quote.payableDepositOffer!.version });
	await admin.mutation(api.services.commands.updateService.updateService, {
		serviceId, rangedPrice: { ...MASSAGE_RANGE, deposit: 50000 },
	});
	expect((await finance()).payableDepositOffer).toBeUndefined();
	expect(await read(appointmentId)).toMatchObject({ rangeOffer: quote.payableDepositOffer!, amountPaid: 45000 });
	await admin.mutation(api.services.commands.updateAppointmentStatus.updateAppointmentStatus, {
		appointmentId, expectedRevision: quote.revision + 1, status: 'arrived',
	});
	expect((await read(appointmentId))?.status).toBe('arrived');
});

it('requires a deposit for operational status changes and releases legacy unpaid arrivals after expiry', async () => {
	const { t, admin, createAppointment, guestPay, read } = await setup();
	const { appointmentId, accessToken, rangeOffer, holdExpiresAt } = await createAppointment();
	for (const status of ['arrived', 'in_service', 'completed'] as const) {
		await expect(admin.mutation(api.services.commands.updateAppointmentStatus.updateAppointmentStatus, {
			appointmentId, status, expectedRevision: 0,
		})).rejects.toThrow('required deposit');
		await expect(admin.mutation(api.services.commands.correctAppointmentStatus.correctAppointmentStatus, {
			appointmentId, status, expectedRevision: 0, effectiveAt: Date.now(),
		})).rejects.toThrow('required deposit');
	}

	await t.run(ctx => ctx.db.patch(appointmentId, { status: 'arrived' }));
	vi.setSystemTime(holdExpiresAt!);
	expect(await guestPay(appointmentId, accessToken)).toMatchObject({ payState: 'expired', money: { depositDue: 0 } });
	await expect(t.mutation(internal.services.payments.stripe.beginCheckout, {
		appointmentId, accessToken, rangeReview: { version: rangeOffer!.version, locale: 'en' }, siteUrl: 'https://example.com',
	})).rejects.toThrow('hold expired');
	await expect(admin.mutation(api.services.commands.recordAppointmentDeposit.recordAppointmentDeposit, {
		appointmentId, expectedRevision: 0, offerVersion: rangeOffer!.version, method: 'cash', idempotencyKey: 'expired-desk-deposit',
	})).rejects.toThrow('hold expired');
	await expect(admin.mutation(api.services.commands.correctAppointmentStatus.correctAppointmentStatus, {
		appointmentId, expectedRevision: 0, status: 'booked', effectiveAt: Date.now(),
	})).rejects.toThrow('hold expired');
	expect(await t.mutation(internal.services.maintenance.expirePendingHolds, {})).toBe(1);
	expect(await read(appointmentId)).toMatchObject({ status: 'cancelled', cancelledBy: 'system:expiry' });
	await createAppointment();
});

it('puts deposit services in a family list: fixed-price total, deposit due now and one payment link per appointment', async () => {
	const { t, admin, staffId } = await setup();
	await admin.mutation(api.services.commands.createService.createService, {
		slug: 'foot-massage', name: 'Foot Massage', description: 'Reflexology', category: 'Wellness',
		durationMin: 60, bufferMin: 15, price: 80000, currency: 'THB', staffIds: [staffId],
	});
	const sessionId = await t.run((ctx) => ctx.db.insert('conversations', {
		guestTokenHash: fixtureGuestTokenHash, channel: 'web', visitorId: 'web-family', visitorName: 'Nadia', visitorPhone: '+66899998888', createdAt: NOW,
	}));
	const add = (serviceSlug: string, time: string, guestName: string) => t.mutation(internal.services.serviceBookings.prepareChatServiceBooking, {
		sessionId, serviceSlug, durationMin: 60, date: DATE, time, guestName,
	});
	await add('aroma-massage', '10:00', 'Nadia');
	const prepared = await add('foot-massage', '12:00', 'Sam');
	expect(prepared).toMatchObject({ items: [{ pricingMode: 'range', dueNow: 30000 }, { price: 80000 }], total: 80000, dueNow: 30000 });
	const presentedPrep = JSON.parse(presentMutationToolResult({ name: 'prepare_service_booking', result: prepared }, 'https://example.com')) as { items: Array<Record<string, unknown>>; total: number; dueNow: number; next: string };
	expect(presentedPrep).toMatchObject({ total: 800, dueNow: 300 });
	expect(presentedPrep.items[0]).not.toHaveProperty('offerVersion');
	expect(presentedPrep.next).toContain('deposit');
	// The total covers only the fixed prices, so the reply says so next to the deposit due now.
	const reply = proposalReply('prepare_service_booking', presentedPrep, 'Book these please');
	expect(reply).toContain('Fixed-price total: ฿800');
	expect(reply).toContain('Deposit due now: ฿300');
	const confirmed = await t.mutation(internal.services.serviceBookings.confirmChatServiceBooking, { sessionId });
	expect(confirmed).toMatchObject({ total: 80000, dueNow: 30000 });
	const presented = JSON.parse(presentMutationToolResult({ name: 'confirm_service_booking', result: confirmed }, 'https://example.com')) as { items: Array<Record<string, unknown>> };
	expect(presented.items[0]).toMatchObject({ status: 'pending_deposit', paymentUrl: expect.stringContaining('/booking/pay?appointmentId=') });
	expect(presented.items[1]).not.toHaveProperty('paymentUrl');
	expect(presented.items[1]).not.toHaveProperty('accessToken');
});

it('rolls back a deposit item, its payment hold and its hold-expiry job when a later item of the list was taken', async () => {
	const { t, admin, staffId } = await setup();
	await admin.mutation(api.services.commands.createService.createService, {
		slug: 'foot-massage', name: 'Foot Massage', description: 'Reflexology', category: 'Wellness',
		durationMin: 60, bufferMin: 15, price: 80000, currency: 'THB', staffIds: [staffId],
	});
	const sessionId = await t.run((ctx) => ctx.db.insert('conversations', {
		guestTokenHash: fixtureGuestTokenHash, channel: 'web', visitorId: 'web-family-conflict', visitorName: 'Nadia', visitorPhone: '+66899998888', createdAt: NOW,
	}));
	const add = (serviceSlug: string, guestName: string) => t.mutation(internal.services.serviceBookings.prepareChatServiceBooking, {
		sessionId, serviceSlug, durationMin: 60, date: DATE, time: '10:00', guestName,
	});
	await add('aroma-massage', 'Nadia');
	// Prepare checks existing appointments only; both items need Mali at 10:00, so confirm refuses the list.
	expect(await add('foot-massage', 'Sam')).toMatchObject({ items: [{ pricingMode: 'range' }, { price: 80000 }] });
	expect(await t.mutation(internal.services.serviceBookings.confirmChatServiceBooking, { sessionId }))
		.toMatchObject({ failedItem: 2, guestName: 'Sam', nothingBooked: true });
	expect(await t.run(ctx => ctx.db.query('appointments').take(5))).toEqual([]);
	expect(await t.run(ctx => ctx.db.query('orders').take(5))).toEqual([]);
	expect(await t.run(ctx => ctx.db.system.query('_scheduled_functions').take(5))).toEqual([]);
	// Without the taken item the deposit item books and schedules its hold expiry.
	await t.mutation(internal.services.serviceBookings.prepareChatServiceBooking, { sessionId, serviceSlug: '', date: '', time: '', guestName: '', action: 'remove', item: 2 });
	expect(await t.mutation(internal.services.serviceBookings.confirmChatServiceBooking, { sessionId })).toMatchObject({ pricingMode: 'range', alreadyConfirmed: false });
	expect(await t.run(ctx => ctx.db.system.query('_scheduled_functions').take(5))).toMatchObject([{ name: expect.stringContaining('expireAppointmentHold') }]);
});

// @vitest-environment edge-runtime
import { convexTest } from 'convex-test';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { api, internal } from '../_generated/api';
import type { Doc } from '../_generated/dataModel';
import schema from '../schema';
import { insertFixture } from '../testing/completeFixture.test-support';
import { asTestOwner, seedTestBranch } from '../testing/staff.test-support';
import { DAY_MS } from '../shared/time';
import { getEffectiveSettings } from '../settings/model';
import type { MessageLanguage } from '../shared/guestProfileOptions';
import { queueBookingEmails, removeBookingDeliveries } from './private/confirmationDelivery';
import { prepareGuestEmail } from './private/deliveryJobs';
import { markBookingPaid } from './private/stays';
import { GUEST_EMAIL_COPY } from './private/guestEmailCopy';
import { bookingEmail } from './private/guestEmailLayout';

/** The guest email outbox (shop plan W5a-1): `localizedGuestDelivery`, private/deliveryJobs.ts. */

const modules = import.meta.glob('/convex/**/*.ts');
const now = Date.UTC(2026, 10, 3, 5);
const day = (offset: number) => new Date(now + offset * DAY_MS).toISOString().slice(0, 10);
const ENV = {
	RESEND_API_KEY: 're_test_only', EMAIL_FROM: 'stay@example.com', OWNER_NOTIFICATION_EMAIL: 'owner@example.com',
	SITE_URL: 'https://resort.example', GUEST_TRIP_VIEW_ENABLED: 'true', GUEST_LOCALIZED_DELIVERY_ENABLED: 'true',
} as const;

beforeEach(() => {
	vi.useFakeTimers();
	vi.setSystemTime(now);
	for (const [name, value] of Object.entries(ENV)) vi.stubEnv(name, value);
});
afterEach(() => {
	vi.useRealTimers();
	vi.unstubAllEnvs();
	vi.unstubAllGlobals();
});

type Mail = { to: string; subject: string; html: string; text: string; key: string | null };

/** Stubs the provider: guest sends listed in `failing` (1-based) fail with an error that quotes the address. */
function stubMail(failing: (guestCall: number) => boolean = () => false) {
	const mails: Mail[] = [];
	let guestCalls = 0;
	vi.stubGlobal('fetch', vi.fn(async (_url: unknown, init?: RequestInit) => {
		const json = (value: unknown, status: number) => new Response(JSON.stringify(value), { status, headers: { 'Content-Type': 'application/json' } });
		const body = JSON.parse(String(init?.body)) as Omit<Mail, 'key'> & { to: string | string[] };
		const mail = { ...body, to: Array.isArray(body.to) ? body.to[0] : body.to, key: new Headers(init?.headers).get('Idempotency-Key') };
		mails.push(mail);
		if (mail.to !== 'owner@example.com' && failing(++guestCalls)) {
			return json({ name: 'internal_server_error', message: `Could not send to ${mail.to}` }, 500);
		}
		return json({ id: `email-${mails.length}` }, 200);
	}));
	return mails;
}

async function setup(fields: Partial<Doc<'bookings'>> = {}) {
	const t = convexTest(schema, modules);
	const admin = await asTestOwner(t, { email: 'desk@example.com', emailVerified: true, tokenIdentifier: 'issuer|desk' });
	const bookingId = await t.run(async (ctx) => {
		const propertyId = await ctx.db.insert('properties', {
			slug: 'villa', name: 'Villa', tagline: '', description: '', pricePerNight: 10000, currency: 'THB', maxGuests: 2,
			bedrooms: 1, bathrooms: 1, area: 40, images: [], amenities: [], tourRoomIds: [], directDiscountPercent: 0, status: 'active',
		});
		return await insertFixture(ctx, 'bookings', {
			propertyId, guestName: 'Guest', guestEmail: 'guest@example.com', guestPhone: '+66812345678', checkIn: day(10), checkOut: day(13),
			guests: 2, nights: 3, subtotal: 30000, discountAmount: 0, total: 30000, currency: 'THB', paymentStatus: 'paid', status: 'confirmed',
			createdAt: now, ...fields,
		});
	});
	/** Lets time pass; only what the server scheduled runs. */
	const wait = async (ms = 1) => {
		for (let step = 0; step < 3; step += 1) {
			vi.advanceTimersByTime(step === 0 ? ms : 1);
			await t.finishInProgressScheduledFunctions();
		}
	};
	const confirm = () => t.run(async (ctx) => queueBookingEmails(ctx, (await ctx.db.get(bookingId))!));
	const jobs = () => t.run((ctx) => ctx.db.query('guestEmailDeliveries').collect());
	const job = async (kind: Doc<'guestEmailDeliveries'>['kind']) => (await jobs()).find((row) => row.kind === kind)!;
	const patch = (values: Partial<Doc<'bookings'>>) => t.run((ctx) => ctx.db.patch(bookingId, values));
	return { t, admin, bookingId, wait, confirm, jobs, job, patch };
}

const tokenIn = (mail: Mail) => /\/trip\/([A-Za-z0-9_-]{43})(?:\s|$)/.exec(mail.text)?.[1];

it('with the switch off, confirmations keep the direct path and nothing goes into the outbox', async () => {
	vi.stubEnv('GUEST_LOCALIZED_DELIVERY_ENABLED', '');
	stubMail();
	const { t, confirm, jobs, bookingId } = await setup();
	await confirm();
	const legacy = await t.run((ctx) => ctx.db.query('bookingConfirmationDeliveries').withIndex('by_bookingId_and_recipient', (q) => q.eq('bookingId', bookingId)).collect());
	expect(legacy.map((row) => row.recipient).sort()).toEqual(['guest', 'owner']);
	expect(await jobs()).toEqual([]);
});

it.each([
	{ locale: 'th' as const, subject: 'ยืนยันการเข้าพักที่ Villa แล้ว', path: '/th/trip/', button: 'เปิด ทริปของฉัน' },
	{ locale: undefined, subject: 'Your stay at Villa is confirmed', path: '/trip/', button: 'Open My trip' },
])('confirms in the stay\'s language ($locale, English when none), with My trip and the same total', async ({ locale, subject, path, button }) => {
	const mails = stubMail();
	const { t, bookingId, wait, confirm, jobs } = await setup({ guestLocale: locale, guestName: 'Guest <b>&', total: 1_234_567 });
	await confirm();
	await wait();
	const guest = mails.find((mail) => mail.to === 'guest@example.com')!;
	const owner = mails.find((mail) => mail.to === 'owner@example.com')!;
	expect(guest.subject).toBe(subject);
	expect(guest.html).toContain(`lang="${locale ?? 'en'}"`);
	expect(guest.html).toContain('฿12,345.67');
	expect(guest.html).toContain('Guest &lt;b&gt;&amp;');
	expect(guest.html).not.toContain('<b>&');
	expect(guest.html).toContain(`href="https://resort.example${path}${tokenIn(guest)}"`);
	expect(guest.html).toContain(`min-height: 44px; line-height: 44px; padding: 0 24px; border-radius: 8px; background: #1f2a44; color: #ffffff; font-weight: 600; text-decoration: none;">${button}</a>`);
	expect(guest.html).toContain('Auralis Cove Retreat');
	expect(guest.html).not.toMatch(/Spin &amp; Stay|unsubscribe|discount/i); // transactional only
	expect(owner).toMatchObject({ subject: `New Booking: Villa (${day(10)} - ${day(13)})` });
	expect(owner.html).toContain('฿12,345.67');
	expect(owner.text).not.toContain('/trip/');
	// Sent once each, the stored message (with its secret link) gone, and the link opens the stay.
	expect((await jobs()).map((row) => [row.kind, row.state, row.envelope, row.locale])).toEqual([
		['stay_confirmed', 'sent', undefined, locale ?? 'en'], ['owner_confirmed', 'sent', undefined, 'en'],
	]);
	expect(await t.query(api.bookings.trip.view, { token: tokenIn(guest)! })).toMatchObject({ state: 'trip' });
	await confirm();
	await wait();
	expect(mails).toHaveLength(2);
	expect(await t.run((ctx) => ctx.db.get(bookingId))).toMatchObject({ confirmationRecipientsTracked: true });
});

it('leaves out My trip while links are off, and still confirms', async () => {
	vi.stubEnv('GUEST_TRIP_VIEW_ENABLED', '');
	const mails = stubMail();
	const { wait, confirm, job } = await setup();
	await confirm();
	await wait();
	expect(mails.find((mail) => mail.to === 'guest@example.com')!.text).not.toContain('/trip/');
	const sent = await job('stay_confirmed');
	expect(sent.state).toBe('sent');
	expect(sent.grantId).toBeUndefined();
});

it('retries under one key and one message; a staff resend is a new, recorded attempt to the stored address only', async () => {
	const mails = stubMail((call) => call <= 2);
	const { t, admin, bookingId, wait, confirm, job, jobs, patch } = await setup();
	await confirm();
	await wait();
	expect(await job('stay_confirmed')).toMatchObject({ state: 'retry', issue: 'provider:internal_server_error', attempts: 1 });
	await wait(60_000);
	await wait(120_000);
	const sent = await job('stay_confirmed');
	expect(sent).toMatchObject({ state: 'sent', attempts: 3 });
	const guestMails = mails.filter((mail) => mail.to === 'guest@example.com');
	expect(guestMails).toHaveLength(3);
	expect(new Set(guestMails.map((mail) => mail.key))).toEqual(new Set([`guest-email/${sent.key}`]));
	expect(new Set(guestMails.map((mail) => mail.html)).size).toBe(1);

	await admin.mutation(api.bookings.guestEmailDelivery.resend, { id: sent._id });
	await expect(admin.mutation(api.bookings.guestEmailDelivery.resend, { id: sent._id })).rejects.toThrow('already on its way');
	await wait();
	const resent = await job('stay_confirmed');
	expect(resent).toMatchObject({ state: 'sent', recipient: 'guest@example.com' });
	expect(resent.audit.map((entry) => [entry.action, entry.by])).toEqual([['queued', 'system'], ['resend', 'desk@example.com']]);
	const last = mails[mails.length - 1];
	expect(last.to).toBe('guest@example.com');
	expect(last.key).not.toBe(guestMails[0].key);

	await patch({ guestEmail: 'someone-else@example.com' });
	await expect(admin.mutation(api.bookings.guestEmailDelivery.resend, { id: sent._id })).rejects.toThrow('address it was meant for');
	await expect(t.mutation(api.bookings.guestEmailDelivery.resend, { id: sent._id })).rejects.toThrow();
	// From the booking sheet, a named retry confirms to the corrected address as a new, recorded job.
	const sheetRow = (await admin.query(api.bookings.admin.getForAdmin, { bookingId }))!.confirmationDeliveries[0];
	await admin.mutation(api.bookings.commands.resendBookingEmails.resendBookingEmails, {
		bookingId, recipient: 'guest', expectedGeneration: sheetRow.generation, expectedAttempt: sheetRow.attempt,
	});
	await wait();
	expect(mails[mails.length - 1].to).toBe('someone-else@example.com');
	const latest = (await jobs()).filter((row) => row.kind === 'stay_confirmed');
	expect(latest.map((row) => [row.recipient, row.state])).toEqual([['guest@example.com', 'sent'], ['someone-else@example.com', 'sent']]);
	expect(latest[1].audit).toMatchObject([{ action: 'queued', by: 'desk@example.com' }]);
});

it('shows staff failed sends with a fixed reason, never provider text, and asks for a provider check when one may have arrived', async () => {
	stubMail(() => true);
	const { t, admin, wait, confirm, job } = await setup();
	await confirm();
	for (const ms of [1, 60_000, 120_000, 240_000]) await wait(ms);
	const failed = await job('stay_confirmed');
	expect(failed).toMatchObject({ state: 'failed', attempts: 4, issue: 'provider:internal_server_error' });
	expect([failed.envelope, failed.grantId]).toEqual([undefined, undefined]);
	expect(await t.run((ctx) => ctx.db.query('tripLinkGrants').collect())).toEqual([]); // the unsent link is withdrawn
	const list = await admin.query(api.bookings.guestEmailDelivery.failed, {});
	expect(list).toMatchObject([{ kind: 'stay_confirmed', recipient: 'guest@example.com', issue: 'The email provider refused it. Try again later.', needsProviderCheck: false }]);
	expect(JSON.stringify(list)).not.toContain('Could not send');
	expect(await t.query(api.bookings.guestEmailDelivery.failed, {}).catch(() => 'refused')).toBe('refused');

	await t.run((ctx) => ctx.db.patch(failed._id, { issue: 'worker_stopped' }));
	expect((await admin.query(api.bookings.guestEmailDelivery.failed, {}))[0]).toMatchObject({ needsProviderCheck: true });
	await expect(admin.mutation(api.bookings.guestEmailDelivery.resend, { id: failed._id })).rejects.toThrow('provider’s history');
	await admin.mutation(api.bookings.guestEmailDelivery.resend, { id: failed._id, providerChecked: true });
	expect((await job('stay_confirmed')).audit.slice(-1)[0]).toMatchObject({ action: 'resend', by: 'desk@example.com', providerChecked: true });
});

it('never confirms a recipient twice across the switch, and the booking sheet reads the outbox', async () => {
	stubMail();
	const { t, admin, bookingId, wait, confirm, jobs } = await setup();
	vi.stubEnv('GUEST_LOCALIZED_DELIVERY_ENABLED', '');
	await confirm();
	vi.stubEnv('GUEST_LOCALIZED_DELIVERY_ENABLED', 'true');
	await confirm();
	expect(await jobs()).toEqual([]); // the legacy rows already confirm both

	await t.run(async (ctx) => {
		for (const row of await ctx.db.query('bookingConfirmationDeliveries').collect()) await ctx.db.delete(row._id);
		await ctx.db.patch(bookingId, { confirmationEmailsQueuedAt: undefined, confirmationRecipientsTracked: undefined });
	});
	await confirm();
	await wait();
	vi.stubEnv('GUEST_LOCALIZED_DELIVERY_ENABLED', ''); // rollback: the legacy path must not mail them again
	await confirm();
	expect(await t.run((ctx) => ctx.db.query('bookingConfirmationDeliveries').collect())).toEqual([]);
	const sheet = await admin.query(api.bookings.admin.getForAdmin, { bookingId });
	expect(sheet?.confirmationDeliveries.map((row) => [row.recipient, row.status])).toEqual([['guest', 'accepted'], ['owner', 'accepted']]);
	// A bulk resend skips what was accepted; a named one goes through the outbox, recorded.
	await admin.mutation(api.bookings.commands.resendBookingEmails.resendBookingEmails, { bookingId });
	expect((await jobs()).every((row) => row.audit.length === 1)).toBe(true);
	const guest = sheet!.confirmationDeliveries[0];
	await admin.mutation(api.bookings.commands.resendBookingEmails.resendBookingEmails, {
		bookingId, recipient: 'guest', expectedGeneration: guest.generation, expectedAttempt: guest.attempt,
	});
	expect((await jobs()).find((row) => row.kind === 'stay_confirmed')!.audit.slice(-1)[0]).toMatchObject({ action: 'resend', by: 'desk@example.com' });
});

it('sends lifecycle emails through the outbox once per event, in the stay\'s language, and not to a stay that no longer needs them', async () => {
	const mails = stubMail();
	const { t, bookingId, wait, jobs, patch } = await setup({ guestLocale: 'de', checkIn: day(2), checkOut: day(4), nights: 2 });
	expect(await t.mutation(internal.bookings.maintenance.queueLifecycleEmails, { kind: 'preArrival', today: day(0) })).toBe(1);
	await wait();
	expect(await t.action(internal.bookings.emails.sendPreArrival, { bookingId })).toEqual({ sent: false, reason: 'booking_not_eligible' });
	await wait();
	expect(mails.map((mail) => mail.subject)).toEqual(['Ihr Aufenthalt in Villa steht bevor']);
	expect(mails[0].html).toContain('„Meine Reise“ öffnen');

	await patch({ status: 'cancelled', cancellationEmailQueuedAt: now });
	await t.action(internal.bookings.emails.sendCancellation, { bookingId });
	await t.action(internal.bookings.emails.sendBookingUpdated, { bookingId });
	await wait();
	expect(mails.map((mail) => mail.subject)).toEqual(['Ihr Aufenthalt in Villa steht bevor', 'Ihre Buchung in Villa ist storniert']);
	expect((await jobs()).map((row) => [row.kind, row.state])).toEqual([['pre_arrival', 'sent'], ['stay_cancelled', 'sent']]);
});

it('deletes a booking\'s outbox rows with the booking', async () => {
	stubMail();
	const { t, bookingId, wait, confirm, jobs } = await setup();
	await confirm();
	await wait();
	await t.run((ctx) => removeBookingDeliveries(ctx, bookingId));
	expect(await jobs()).toEqual([]);
});

describe('every real confirmation path queues both recipients in the outbox (switch on)', () => {
	const sentBoth = async (s: Awaited<ReturnType<typeof setup>>, mails: Mail[]) => {
		await s.wait();
		const jobs = (await s.jobs()).filter((row) => row.sourceId === s.bookingId);
		expect(jobs.map((row) => [row.kind, row.state]).sort()).toEqual([['owner_confirmed', 'sent'], ['stay_confirmed', 'sent']]);
		expect(mails.map((mail) => mail.to).sort()).toEqual(['guest@example.com', 'owner@example.com']);
		expect(await s.t.run((ctx) => ctx.db.get(s.bookingId))).toMatchObject({ status: 'confirmed', confirmationRecipientsTracked: true });
	};
	const pending = { status: 'pending', paymentStatus: 'pending', amountPaid: 0 } as const;

	it('a payment recorded by staff (recordStayPayment through markBookingPaid)', async () => {
		const mails = stubMail();
		const s = await setup(pending);
		await s.admin.mutation(api.bookings.commands.updateBooking.updateBooking, { bookingId: s.bookingId, action: 'markPaid', notifyGuest: true });
		await sentBoth(s, mails);
	});

	it('an online payment (the Stripe webhook path)', async () => {
		const mails = stubMail();
		const s = await setup(pending);
		await s.t.run(async (ctx) => { await markBookingPaid(ctx, s.bookingId, 'stripe'); });
		await sentBoth(s, mails);
	});

	it('a stay confirmed without payment (confirmStay)', async () => {
		const mails = stubMail();
		const s = await setup(pending);
		await s.admin.mutation(api.bookings.commands.updateBooking.updateBooking, { bookingId: s.bookingId, action: 'confirm', notifyGuest: true });
		await sentBoth(s, mails);
	});

	it('a staff booking created confirmed (createBooking)', async () => {
		const mails = stubMail();
		const s = await setup({ status: 'cancelled', guestEmail: undefined });
		const bookingId = await s.admin.mutation(api.bookings.commands.createBooking.createBooking, {
			propertySlug: 'villa', guestName: 'Guest', guestPhone: '+66812345678', guestEmail: 'guest@example.com',
			checkIn: day(20), checkOut: day(22), guests: 2, confirmed: true, notifyGuest: true,
		});
		await sentBoth({ ...s, bookingId }, mails);
	});

	it('a cancelled stay reopened as confirmed (reopenBooking)', async () => {
		const mails = stubMail();
		const s = await setup({ ...pending, status: 'cancelled', cancelledAt: now });
		const booking = (await s.t.run((ctx) => ctx.db.get(s.bookingId)))!;
		await s.admin.mutation(api.bookings.commands.reopenBooking.reopenBooking, {
			bookingId: s.bookingId, expectedRevision: booking.revision ?? 0, confirmed: true, reason: 'Guest called back', notifyGuest: true,
		});
		await sentBoth(s, mails);
	});

	it('never marks a stay tracked when nothing could be queued', async () => {
		stubMail();
		const { t, bookingId, jobs } = await setup(pending);
		await t.run(async (ctx) => queueBookingEmails(ctx, (await ctx.db.get(bookingId))!));
		expect(await jobs()).toEqual([]);
		const booking = (await t.run((ctx) => ctx.db.get(bookingId)))!;
		expect([booking.confirmationEmailsQueuedAt, booking.confirmationRecipientsTracked]).toEqual([undefined, undefined]);
	});

	it('two confirmations in the same millisecond are two jobs', async () => {
		stubMail();
		const { t, bookingId, jobs } = await setup();
		await t.run(async (ctx) => {
			await queueBookingEmails(ctx, (await ctx.db.get(bookingId))!, true);
			await queueBookingEmails(ctx, (await ctx.db.get(bookingId))!, true);
		});
		expect(new Set((await jobs()).map((row) => row.key)).size).toBe(4);
	});
});

it('a staff retry of a stay never confirmed records who asked', async () => {
	stubMail();
	const { admin, bookingId, jobs } = await setup();
	await admin.mutation(api.bookings.commands.resendBookingEmails.resendBookingEmails, { bookingId });
	const queued = await jobs();
	expect(queued.map((row) => row.kind).sort()).toEqual(['owner_confirmed', 'stay_confirmed']);
	expect(queued.map((row) => row.audit)).toEqual([[expect.objectContaining({ action: 'queued', by: 'desk@example.com' })], [expect.objectContaining({ action: 'queued', by: 'desk@example.com' })]]);
});

it('after switching off, a reopened stay shows and retries its new direct send, not the older outbox job', async () => {
	stubMail((call) => call > 1);
	const { t, admin, bookingId, wait, jobs } = await setup({ status: 'pending', paymentStatus: 'pending', amountPaid: 0 });
	await admin.mutation(api.bookings.commands.updateBooking.updateBooking, { bookingId, action: 'confirm', notifyGuest: true });
	await wait();
	expect((await jobs()).map((row) => row.state)).toEqual(['sent', 'sent']);
	vi.stubEnv('GUEST_LOCALIZED_DELIVERY_ENABLED', '');
	await admin.mutation(api.bookings.commands.updateBooking.updateBooking, { bookingId, action: 'cancel', notifyGuest: false, reason: 'Guest asked' });
	const cancelled = (await t.run((ctx) => ctx.db.get(bookingId)))!;
	await admin.mutation(api.bookings.commands.reopenBooking.reopenBooking, {
		bookingId, expectedRevision: cancelled.revision ?? 0, confirmed: true, reason: 'Guest called back', notifyGuest: true,
	});
	for (const ms of [1, 60_000, 120_000, 240_000]) await wait(ms);
	const sheet = (await admin.query(api.bookings.admin.getForAdmin, { bookingId }))!.confirmationDeliveries;
	const guest = sheet.find((row) => row.recipient === 'guest')!;
	expect(guest).toMatchObject({ status: 'failed', attempt: 4 });
	expect(guest.generation).not.toMatch(/^guest-email\//);
	await admin.mutation(api.bookings.commands.resendBookingEmails.resendBookingEmails, {
		bookingId, recipient: 'guest', expectedGeneration: guest.generation, expectedAttempt: guest.attempt,
	});
	const row = await t.run((ctx) => ctx.db.query('bookingConfirmationDeliveries').withIndex('by_bookingId_and_recipient', (q) => q.eq('bookingId', bookingId).eq('recipient', 'guest')).unique());
	expect(row).toMatchObject({ attempt: 5, status: 'queued' });
	expect((await jobs()).every((job) => job.audit.length === 1)).toBe(true);
});

it('a job queued before the switch goes off still finishes', async () => {
	const mails = stubMail();
	const { wait, confirm, jobs } = await setup();
	await confirm();
	vi.stubEnv('GUEST_LOCALIZED_DELIVERY_ENABLED', '');
	await wait();
	expect((await jobs()).map((row) => row.state)).toEqual(['sent', 'sent']);
	expect(mails).toHaveLength(2);
});

it('an owner address changed only in letter case still gets its notice', async () => {
	const mails = stubMail();
	const { wait, confirm, job } = await setup();
	await confirm();
	vi.stubEnv('OWNER_NOTIFICATION_EMAIL', ' Owner@Example.com ');
	await wait();
	expect(await job('owner_confirmed')).toMatchObject({ state: 'sent' });
	expect(mails.some((mail) => mail.to === 'owner@example.com')).toBe(true);
});

it('a worker that stopped keeps the job uncertain through later plain failures: the link stays and staff check first', async () => {
	stubMail(() => true);
	const { t, admin, wait, confirm, job } = await setup();
	await confirm();
	const queued = await job('stay_confirmed');
	// The first attempt starts, then its worker stops without recording an answer.
	await t.run((ctx) => prepareGuestEmail(ctx, { deliveryId: queued._id, attempt: 0 }));
	await wait(5 * 60_000);
	expect(await job('stay_confirmed')).toMatchObject({ state: 'retry', issue: 'worker_stopped', uncertain: true });
	for (const ms of [60_000, 120_000, 240_000]) await wait(ms);
	const failed = await job('stay_confirmed');
	expect(failed).toMatchObject({ state: 'failed', attempts: 4, issue: 'provider:internal_server_error', uncertain: true });
	expect(failed.grantId).toBeDefined();
	expect(await t.run((ctx) => ctx.db.get(failed.grantId!))).not.toBeNull();
	const listed = (await admin.query(api.bookings.guestEmailDelivery.failed, {})).find((row) => row.id === failed._id);
	expect(listed).toMatchObject({ needsProviderCheck: true, canResend: true });
	await admin.mutation(api.bookings.guestEmailDelivery.resend, { id: failed._id, providerChecked: true });
	expect((await job('stay_confirmed')).uncertain).toBeUndefined();
});

it('past the safe replay window a retry sends nothing and asks for a provider check', async () => {
	stubMail();
	const { t, admin, confirm, job } = await setup();
	await confirm();
	const queued = await job('stay_confirmed');
	await t.run((ctx) => ctx.db.patch(queued._id, { state: 'retry', attempts: 1, firstSendAt: now - 24 * 60 * 60_000 }));
	expect(await t.mutation(internal.bookings.guestEmailDelivery.prepare, { deliveryId: queued._id, attempt: 1 })).toBeNull();
	const ended = await job('stay_confirmed');
	expect([ended.state, ended.issue, ended.envelope]).toEqual(['failed', 'outcome_unknown', undefined]);
	expect((await admin.query(api.bookings.guestEmailDelivery.failed, {}))[0]).toMatchObject({ needsProviderCheck: true });
});

it('the sweep restarts lost steps and ends a send whose worker stopped', async () => {
	const mails = stubMail();
	const { t, bookingId, wait, jobs } = await setup();
	const old = now - 11 * 60_000;
	const base = { sourceId: bookingId, recipient: 'guest@example.com', locale: 'en' as const, createdAt: old, nextAt: old, audit: [{ at: old, by: 'system', action: 'queued' as const }] };
	await t.run(async (ctx) => {
		await ctx.db.insert('guestEmailDeliveries', { ...base, key: 'stay_confirmed:lost', kind: 'stay_confirmed', sendKey: 'guest-email/stay_confirmed:lost', state: 'queued', attempts: 0 });
		await ctx.db.insert('guestEmailDeliveries', { ...base, key: 'booking_update:lost', kind: 'booking_update', sendKey: 'guest-email/booking_update:lost', state: 'sending', attempts: 1, firstSendAt: old });
	});
	await t.mutation(internal.bookings.guestEmailDelivery.sweep, {});
	await wait();
	expect((await jobs()).map((row) => [row.key, row.state, row.issue, row.uncertain])).toEqual([
		['stay_confirmed:lost', 'sent', undefined, undefined], ['booking_update:lost', 'retry', 'worker_stopped', true],
	]);
	expect(mails).toHaveLength(1);
});

it('refuses the failed list and resend to staff without the bookings desk', async () => {
	stubMail(() => true);
	const { t, wait, confirm, job } = await setup();
	await confirm();
	for (const ms of [1, 60_000, 120_000, 240_000]) await wait(ms);
	const identity = { email: 'manager-other@example.com', tokenIdentifier: 'other-manager', emailVerified: true };
	await t.run(async (ctx) => ctx.db.insert('staffGrants', {
		role: 'manager', email: identity.email, tokenIdentifier: identity.tokenIdentifier, branchIds: [await seedTestBranch(ctx, 'other-branch')],
		createdAt: now, updatedAt: now, updatedByEmail: 'desk@example.com',
	}));
	const other = t.withIdentity(identity);
	expect(await other.query(api.bookings.guestEmailDelivery.failed, {})).toEqual([]);
	await expect(other.mutation(api.bookings.guestEmailDelivery.resend, { id: (await job('stay_confirmed'))._id })).rejects.toThrow('Email unavailable');
});

it('renders every email in all 11 languages with no placeholder left', async () => {
	const { t } = await setup();
	const rendered = await t.run(async (ctx) => {
		const settings = await getEffectiveSettings(ctx);
		const stay = { guestName: 'Guest', villa: 'Villa', checkIn: day(10), checkOut: day(13), nights: 3, guests: 2, total: 30000, currency: 'THB', tripLink: 'https://resort.example/trip/x' };
		return (Object.keys(GUEST_EMAIL_COPY) as MessageLanguage[]).flatMap((locale) =>
			(['stay_confirmed', 'booking_update', 'stay_cancelled', 'pre_arrival', 'post_stay'] as const).map((kind) => ({ locale, ...bookingEmail(kind, locale, stay, settings) })));
	});
	expect(new Set(rendered.map((mail) => mail.locale)).size).toBe(11);
	for (const mail of rendered) {
		expect(mail.html).toContain(`lang="${mail.locale}"`);
		expect(mail.subject).toContain('Villa');
		expect(`${mail.subject}${mail.text}`).not.toMatch(/\{[a-z]+\}/);
	}
});


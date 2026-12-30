import { convexTest } from 'convex-test';
import { vi } from 'vitest';
import { api, internal } from '../_generated/api';
import type { Doc, Id } from '../_generated/dataModel';
import schema from '../schema';
import { configFrom, withTimeIds, type MessageId, type NotificationConfig, type SentMessageSetting } from '../shared/notifications/types';
import { BOOKING_RULE_DEFAULTS } from '../shared/siteSettings';
import type { CustomerPermission } from '../shared/customerPermissions';
import { DAY_MS, resortTodayIso } from '../shared/time';
import { insertFixture } from './completeFixture.test-support';
import { asTestOwner, seedTestBranch } from './staff.test-support';

/** A resort with one villa, a clock that runs everything the server and its crons would, and a mail provider that only writes down what it is given. */

const modules = import.meta.glob('/convex/**/*.ts');
// Weeks of ticks and crons take some seconds on a busy machine.
vi.setConfig({ testTimeout: 120_000 });
/** 12:00 at the resort, a Tuesday. */
export const start = Date.UTC(2026, 10, 3, 5);
export const HOUR = 3_600_000;
export const day = (offset: number) => new Date(start + offset * DAY_MS).toISOString().slice(0, 10);
/** That many days from the start, at this time at the resort. */
export const at = (offset: number, time: string) => Date.parse(`${day(offset)}T${time}:00+07:00`);
/** A moment as the resort reads it: days from the start, and the time. */
export const when = (instant: number) => `${Math.round((Date.parse(resortTodayIso(instant)) - Date.parse(day(0))) / DAY_MS)} ${new Date(instant + 7 * HOUR).toISOString().slice(11, 16)}`;

export function openResort() {
	vi.useFakeTimers();
	vi.setSystemTime(start);
	for (const [name, value] of Object.entries({
		RESEND_API_KEY: 're_test_only', EMAIL_FROM: 'stay@example.com', OWNER_NOTIFICATION_EMAIL: 'owner@example.com',
		SITE_URL: 'https://resort.example', GUEST_TRIP_VIEW_ENABLED: 'true',
	})) vi.stubEnv(name, value);
}
export function closeResort() {
	vi.useRealTimers();
	vi.unstubAllEnvs();
	vi.unstubAllGlobals();
}

type SettingsRow = Doc<'notificationSettings'>;
/**
 * The settings in force before the owner changes any, with these messages changed. “Before your trip” is on, as an
 * owner may switch it on: the timing tests need a message a week ahead.
 */
export function config(messages: Partial<Record<MessageId, SentMessageSetting>> = {}, change: Partial<NotificationConfig> = {}): NotificationConfig {
	const usual = configFrom(undefined, BOOKING_RULE_DEFAULTS);
	let made = 0;
	const messagesNow = { ...usual.messages, trip: { ...usual.messages.trip, on: true }, ...messages };
	// As if it had always been on: what was switched on only counts from then.
	return withTimeIds({ ...usual, ...change, messages: messagesNow }, { ...usual, messages: { ...usual.messages, trip: { ...usual.messages.trip, on: messagesNow.trip.on } } }, () => `time-${++made}`, 0);
}

export type Mail = { at: number; to: string; subject: string; text: string; html: string; reply_to?: string; key: string };
/** `accept` takes a mail; `refuse` says no for good; `lose` takes it, but the answer never comes back. */
type Provider = 'accept' | 'refuse' | 'busy' | 'lose';

/** `row`: the owner's settings; none at all when left out. `checksOut`: the desk checks each guest out on their last day. */
export async function resort(row?: Partial<Omit<SettingsRow, '_id' | '_creationTime'>>, { limits = false, checksOut = false } = {}) {
	const all: Mail[] = [], taken = new Map<string, string>();
	/** `takes`: each request it took, also one it took before, whose answer was lost. */
	const provider = { does: 'accept' as Provider, takes: [] as { at: number; mail: Mail; again: boolean }[] };
	vi.stubGlobal('fetch', vi.fn(async (_url: unknown, init?: RequestInit) => {
		const answer = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
		if (provider.does === 'refuse') return answer(422, { name: 'validation_error', message: 'Not this one' });
		if (provider.does === 'busy') return answer(500, { name: 'application_error', message: 'Later' });
		const key = new Headers(init?.headers).get('Idempotency-Key') ?? '', id = taken.get(key) ?? `email-${all.length + 1}`;
		// The provider replays a key it knows: the guest gets one email.
		const before = all.find((mail) => key !== '' && mail.key === key), mail = before ?? { at: Date.now(), ...JSON.parse(String(init?.body)) as Omit<Mail, 'at' | 'key'>, key };
		if (!before) all.push(mail);
		provider.takes.push({ at: Date.now(), mail, again: before !== undefined });
		if (key) taken.set(key, id);
		if (provider.does === 'lose') throw new TypeError('fetch failed');
		return answer(200, { id });
	}));
	/** `limits`: what one call may read, as Convex has it. */
	const t = limits ? convexTest({ schema, modules, transactionLimits: true }) : convexTest(schema, modules);
	const admin = await asTestOwner(t, { email: 'desk@example.com', emailVerified: true, tokenIdentifier: 'issuer|desk' });
	await t.run(async (ctx) => {
		await seedTestBranch(ctx);
		await ctx.db.insert('siteSettings', {
			channelAi: { line: true, whatsapp: true, facebook: true, instagram: true },
			key: 'default', businessName: 'Sample Resort', address: '1 Sample Road', contactEmail: 'stay@example.com', contactPhone: '+66 81 000 0000',
			updatedAt: start, updatedByEmail: 'desk@example.com',
		});
		if (row) await ctx.db.insert('notificationSettings', { key: 'default', on: true, since: start, config: config(), revision: 1, updatedAt: start, updatedBy: 'desk@example.com', ...row });
	});
	const villa = (slug: string) => t.run((ctx) => ctx.db.insert('properties', {
		slug, name: 'Villa Sample', tagline: '', description: '', pricePerNight: 1_000_000, currency: 'THB', maxGuests: 4,
		bedrooms: 1, bathrooms: 1, area: 40, images: [], amenities: [], tourRoomIds: [], directDiscountPercent: 0, status: 'active',
	}));
	const propertyId = await villa('villa');
	const guest = { propertyId, guestName: 'Sample Guest', guestEmail: 'guest@example.com', guestPhone: '+66810000001', guests: 2 };
	const book = (fields: Partial<Doc<'bookings'>> = {}) => t.run((ctx) => insertFixture(ctx, 'bookings', {
		...guest, checkIn: day(10), checkOut: day(13), nights: 3, subtotal: 3_000_000, discountAmount: 0, total: 3_000_000, currency: 'THB',
		paymentStatus: 'pending', status: 'pending', createdAt: Date.now(), source: 'web', ...fields,
	}));
	const read = async <T extends 'bookings' | 'notificationJobs' | 'guestEmailDeliveries' | 'tripLinkGrants'>(id: Id<T>) => (await t.run((ctx) => ctx.db.get(id)))! as Doc<T>;
	const revision = async (bookingId: Id<'bookings'>) => (await read(bookingId)).revision ?? 0;
	const settings = async () => (await t.run((ctx) => ctx.db.query('notificationSettings').first()))!;

	/** Runs what the server scheduled for up to now. */
	const settle = async () => {
		for (let round = 0; round < 40; round++) {
			vi.advanceTimersByTime(0);
			await t.finishInProgressScheduledFunctions();
			const open = await t.run((ctx) => ctx.db.system.query('_scheduled_functions').collect());
			if (!open.some((job) => job.state.kind === 'pending' && job.scheduledTime <= Date.now())) return;
		}
		throw new Error('The server keeps scheduling work for now.');
	};
	const tick = async () => {
		if (checksOut) await t.run(async (ctx) => {
			for (const stay of await ctx.db.query('bookings').collect()) if (stay.status === 'confirmed' && stay.stayStatus !== 'checked_out' && stay.checkOut <= resortTodayIso(Date.now())) await ctx.db.patch(stay._id, { stayStatus: 'checked_out' });
		});
		await t.mutation(internal.notifications.run.tick, {});
		await settle();
	};
	/** Lets time pass until then, with every scheduled step and the crons that send guest emails: at these hours of the resort, for speed. */
	const until = async (target: number, hours: readonly number[] = [8, 9, 10, 18]) => {
		for (;;) {
			await settle();
			const now = Date.now();
			if (now >= target) return;
			const open = await t.run((ctx) => ctx.db.system.query('_scheduled_functions').collect());
			let hour = Math.floor(now / HOUR) * HOUR + HOUR;
			while (hour < target && !hours.includes(new Date(hour + 7 * HOUR).getUTCHours())) hour += HOUR;
			const next = Math.min(target, hour, ...open.filter((job) => job.state.kind === 'pending' && job.scheduledTime > now).map((job) => job.scheduledTime));
			vi.advanceTimersByTime(next - now);
			await settle();
			const time = new Date(next + 7 * HOUR).getUTCHours();
			if (next !== hour || !hours.includes(time)) continue;
			if (time === 9) for (const kind of ['preArrival', 'review'] as const) await t.mutation(internal.bookings.maintenance.queueLifecycleEmails, { kind });
			await t.mutation(internal.bookings.guestEmailDelivery.sweep, {});
			await tick();
		}
	};
	const { settings: owner } = api.notifications;
	const press = (button: 'start' | 'stop' | 'pause' | 'resume') => async () => {
		await admin.mutation(owner[button], { expectedRevision: (await admin.query(owner.get, {})).revision });
		await settle();
	};
	const { updateBooking } = api.bookings.commands.updateBooking, { editBooking } = api.bookings.commands.editBooking;
	return {
		start: press('start'), stop: press('stop'), pause: press('pause'), resume: press('resume'),
		/** Someone of the team, at the resort or at a shop elsewhere. */
		staff: async (role: 'manager' | 'cashier', access?: CustomerPermission[], place: 'resort' | 'shop' = 'resort') => {
			const identity = { email: `${role}@example.com`, tokenIdentifier: `issuer|${role}`, emailVerified: true };
			await t.run(async (ctx) => {
				const branchId = await seedTestBranch(ctx, place === 'resort' ? undefined : place);
				await ctx.db.insert('staffGrants', { email: identity.email, tokenIdentifier: identity.tokenIdentifier, role, branchIds: [branchId], displayName: null, ...(access ? { customerAccess: access } : {}), createdAt: 1, updatedAt: 1, updatedByEmail: 'desk@example.com' });
			});
			return t.withIdentity(identity);
		},
		t, admin, propertyId, villa, guest, provider, book, read, revision, settings, settle, tick, until,
		/** What reached the guests, oldest first: when, and the subject. */
		mails: () => all.filter((mail) => String(mail.to) !== 'owner@example.com'),
		sent: () => all.filter((mail) => String(mail.to) !== 'owner@example.com').map((mail) => `${when(mail.at)} ${mail.subject}`),
		jobs: () => t.run((ctx) => ctx.db.query('notificationJobs').collect()),
		/** Each message's state, with why, and what became of each try. */
		states: async () => (await t.run((ctx) => ctx.db.query('notificationJobs').collect()))
			.map(({ message, state, reason, tries }) => [message, state, ...(reason ? [reason] : []), ...tries.map((item) => `${item.app}:${item.code ?? item.state}`)].join(' ')),
		/** The scheduler loses everything it still had to do. */
		lose: () => t.run(async (ctx) => { for (const job of await ctx.db.system.query('_scheduled_functions').collect()) if (job.state.kind === 'pending') await ctx.scheduler.cancel(job._id); }),
		confirm: async (bookingId: Id<'bookings'>) => { await admin.mutation(updateBooking, { bookingId, action: 'confirm' }); await settle(); },
		cancel: async (bookingId: Id<'bookings'>) => { await admin.mutation(updateBooking, { bookingId, action: 'cancel', reason: 'Asked to' }); await settle(); },
		edit: async (bookingId: Id<'bookings'>, change: { checkIn: string; checkOut: string; guestEmail?: string; guestPhone?: string }) => {
			await admin.mutation(editBooking, { bookingId, ...guest, ...change, expectedRevision: await revision(bookingId) });
			await settle();
		},
	};
}

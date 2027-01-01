import { asTestOwner } from './testing/staff.test-support';
import { insertFixture } from './testing/completeFixture.test-support';
import { queueBookingEmails } from './bookings/private/confirmationDelivery';
import { respondTest } from './testing/turn.test-support';
// @vitest-environment edge-runtime

import { convexTest } from 'convex-test';
import type { FunctionArgs } from 'convex/server';
import { fixtureGuestToken, fixtureGuestTokenHash } from "./testing/fixtures.test-support";
import { afterEach, describe, expect, it, vi } from 'vitest';
import { api, internal } from './_generated/api';
import { PRIMARY_BRANCH } from './branches/model';
import schema from './schema';
import { LIVE_POLICY_ERROR, RETIRED_EMAIL_FOOTER, SITE_DEFAULTS } from './shared/siteSettings';
import { openAiSays } from './testing/ai.test-support';

const modules = import.meta.glob('./**/*.ts');
const DAY = 86_400_000;
const OWN_POLICY = 'Full refund up to 7 days before check-in.';

afterEach(() => {
	vi.useRealTimers();
	vi.unstubAllEnvs();
	vi.unstubAllGlobals();
});

async function setup() {
	const t = convexTest(schema, modules);
	return { t, admin: await asTestOwner(t, { emailVerified: true, email: 'admin@example.com', tokenIdentifier: 'admin' }) };
}

describe('settings get/update', () => {
	it('returns defaults until saved, then merges saved values', async () => {
		const { t, admin } = await setup();
		const initial = await admin.query(api.settings.settings.get, {});
		expect(initial.businessName).toBe(SITE_DEFAULTS.businessName);
		expect(initial.checkInTime).toBe('14:00');
		expect(initial.timezone).toBe('Asia/Bangkok');
		expect(initial.ai.maxWords).toBe(150);
		expect(initial.updatedAt).toBeNull();

		await admin.mutation(api.settings.settings.update, {
			business: { businessName: '  Sea Breeze  ', currency: 'usd', checkInTime: '15:00', contactPhone: '' }
		});
		await admin.mutation(api.settings.settings.update, { ai: { maxWords: 80 } });
		await admin.mutation(api.settings.settings.update, { ai: { tone: 'playful' }, email: { fromName: 'Sea Breeze Team' } });

		const saved = await admin.query(api.settings.settings.get, {});
		expect(saved).toMatchObject({
			businessName: 'Sea Breeze',
			currency: 'USD',
			checkInTime: '15:00',
			checkOutTime: '11:00',
			contactPhone: '',
			tagline: SITE_DEFAULTS.tagline,
			ai: { tone: 'playful', maxWords: 80 },
			email: { fromName: 'Sea Breeze Team', footer: SITE_DEFAULTS.email.footer },
			updatedByEmail: 'admin@example.com'
		});
		expect(await t.query(internal.settings.settings.effective, {})).toMatchObject({ businessName: 'Sea Breeze' });
		expect(await t.run(async (ctx) => (await ctx.db.query('siteSettings').collect()).length)).toBe(1);
	});

	it('exposes only non-sensitive fields publicly', async () => {
		const { t, admin } = await setup();
		await admin.mutation(api.settings.settings.update, {
			business: { businessName: 'Sea Breeze' },
			ai: { extraInstructions: 'secret prompt' },
			email: { ownerNotificationEmail: 'owner@example.com' }
		});
		const profile = await t.query(api.settings.settings.publicProfile, {});
		expect(profile.businessName).toBe('Sea Breeze');
		expect(profile).not.toHaveProperty('ai');
		expect(profile).not.toHaveProperty('email');
		expect(profile).not.toHaveProperty('updatedByEmail');
	});

	it('publishes no phone, WhatsApp or LINE until one is saved, then exactly the saved one', async () => {
		const { t, admin } = await setup();
		const contacts = async () => {
			const { contactPhone, whatsapp, lineId, lineUrl } = await t.query(api.settings.settings.publicProfile, {});
			return { contactPhone, whatsapp, lineId, lineUrl };
		};
		expect(await contacts()).toEqual({ contactPhone: '', whatsapp: '', lineId: '', lineUrl: '' });
		await admin.mutation(api.settings.settings.update, { business: { whatsapp: '+66 2 000 0000' } });
		expect(await contacts()).toEqual({ contactPhone: '', whatsapp: '+66 2 000 0000', lineId: '', lineUrl: '' });
	});

	it('publishes the guest policy, and a Settings change reaches it at once', async () => {
		const { t, admin } = await setup();
		expect((await t.query(api.settings.settings.publicProfile, {})).guestPolicy).toEqual({
			checkInLocal: '14:00', checkOutLocal: '11:00', cancellationText: SITE_DEFAULTS.cancellationPolicy, newStayHoldMinutes: 30, policyRevision: 0
		});
		await admin.mutation(api.settings.settings.update, {
			business: { cancellationPolicy: 'Full refund up to 7 days before arrival.', checkOutTime: '10:30' }, bookingRules: { unpaidHoldMinutes: 45 }
		});
		const policy = (await t.query(api.settings.settings.publicProfile, {})).guestPolicy;
		expect(policy).toEqual({ checkInLocal: '14:00', checkOutLocal: '10:30', cancellationText: 'Full refund up to 7 days before arrival.', newStayHoldMinutes: 45, policyRevision: 1 });
		// Only the allowlisted policy fields: nothing else from Settings rides along.
		expect(Object.keys(policy).sort()).toEqual(['cancellationText', 'checkInLocal', 'checkOutLocal', 'newStayHoldMinutes', 'policyRevision']);
		await admin.mutation(api.settings.settings.update, { business: { cancellationPolicy: '' } });
		expect((await t.query(api.settings.settings.publicProfile, {})).guestPolicy).toMatchObject({ cancellationText: null, policyRevision: 2 });
		// Changes a guest wouldn't read leave the policy revision alone, so no review is asked again.
		await admin.mutation(api.settings.settings.update, { ai: { tone: 'playful' }, bookingRules: { minNights: 2 }, business: { tagline: 'New tagline' } });
		expect((await t.query(api.settings.settings.publicProfile, {})).guestPolicy.policyRevision).toBe(2);
	});

	it('keeps the guest switches off (demo mode) until the owner turns them on, with history and restore', async () => {
		const { t, admin } = await setup();
		expect(await t.query(api.settings.settings.publicProfile, {})).toMatchObject({ siteMode: 'demo', allInRates: false });
		await admin.mutation(api.settings.settings.update, { business: { cancellationPolicy: OWN_POLICY }, switches: { siteMode: 'live', allInRates: true } });
		expect(await t.query(api.settings.settings.publicProfile, {})).toMatchObject({ siteMode: 'live', allInRates: true });
		const changes = await t.run(ctx => ctx.db.query('recordChanges').withIndex('by_entityType_and_entityId_and_recordedAt', q => q.eq('entityType', 'settings').eq('entityId', 'default')).collect());
		const latest = changes[changes.length - 1];
		expect(latest.after).toMatchObject({ siteMode: 'live', allInRates: true });
		expect(latest.before).toMatchObject({ siteMode: 'demo', allInRates: false });
		// Restoring the earlier snapshot restores its switches; one from before switches existed keeps the current ones.
		await admin.mutation(api.settings.settings.restore, { historyId: latest._id, expectedRevision: 1, side: 'before' });
		expect(await t.query(api.settings.settings.publicProfile, {})).toMatchObject({ siteMode: 'demo', allInRates: false });
		await admin.mutation(api.settings.settings.update, { switches: { allInRates: true } });
		const { siteMode, allInRates, ...withoutSwitches } = latest.after as Record<string, unknown>;
		expect([siteMode, allInRates]).toEqual(['live', true]);
		const legacy = await t.run(ctx => ctx.db.insert('recordChanges', {
			entityType: latest.entityType, entityId: latest.entityId, recordedAt: latest.recordedAt, effectiveAt: latest.effectiveAt,
			actor: latest.actor, kind: latest.kind, before: latest.before, after: withoutSwitches,
		}));
		await admin.mutation(api.settings.settings.restore, { historyId: legacy, expectedRevision: 3, side: 'after' });
		expect(await t.query(api.settings.settings.publicProfile, {})).toMatchObject({ siteMode: 'demo', allInRates: true });
	});

	it("refuses to go live, or stay live, without the owner's own cancellation policy (WIRE-1a)", async () => {
		const { t, admin } = await setup();
		const update = (args: FunctionArgs<typeof api.settings.settings.update>) => admin.mutation(api.settings.settings.update, args);
		const goLive = { switches: { siteMode: 'live' as const } };
		// A ConvexError, whose data production shows the owner (a plain Error reads "Server Error").
		const refused = { data: LIVE_POLICY_ERROR };
		// Never saved: the merged settings carry the demo text.
		await expect(update(goLive)).rejects.toMatchObject(refused);
		await update({ business: { cancellationPolicy: ` ${SITE_DEFAULTS.cancellationPolicy} ` } });
		await expect(update(goLive)).rejects.toMatchObject(refused);
		await update({ business: { cancellationPolicy: '' } });
		await expect(update({ ...goLive, business: { cancellationPolicy: '  ' } })).rejects.toMatchObject(refused);
		expect(await t.query(api.settings.settings.publicProfile, {})).toMatchObject({ siteMode: 'demo' });

		await update({ business: { cancellationPolicy: OWN_POLICY }, ...goLive });
		expect(await t.query(api.settings.settings.publicProfile, {})).toMatchObject({ siteMode: 'live' });
		// While live, the policy can't go back to blank or the demo text, by Business or by a restore.
		await expect(update({ business: { cancellationPolicy: SITE_DEFAULTS.cancellationPolicy } })).rejects.toMatchObject(refused);
		await update({ switches: { allInRates: true } });
		const changes = await t.run(ctx => ctx.db.query('recordChanges').withIndex('by_entityType_and_entityId_and_recordedAt', q => q.eq('entityType', 'settings').eq('entityId', 'default')).collect());
		const latest = changes[changes.length - 1];
		const demoText = await t.run(ctx => ctx.db.insert('recordChanges', {
			entityType: latest.entityType, entityId: latest.entityId, recordedAt: latest.recordedAt, effectiveAt: latest.effectiveAt,
			actor: latest.actor, kind: latest.kind, before: latest.before, after: { ...(latest.after as object), cancellationPolicy: SITE_DEFAULTS.cancellationPolicy },
		}));
		await expect(admin.mutation(api.settings.settings.restore, { historyId: demoText, expectedRevision: 4, side: 'after' })).rejects.toMatchObject(refused);
		expect((await t.query(api.settings.settings.publicProfile, {})).guestPolicy).toMatchObject({ cancellationText: OWN_POLICY });
		// Back to demo is always allowed.
		await update({ switches: { siteMode: 'demo' } });
	});

	it('sends no retired brand footer, even one saved from the old prefilled form', async () => {
		const { t } = await setup();
		expect(SITE_DEFAULTS.email.footer).toBe('');
		expect((await t.query(internal.settings.settings.effective, {})).email.footer).toBe('');
		await t.run(ctx => ctx.db.insert('siteSettings', { key: 'default', revision: 1, email: { footer: RETIRED_EMAIL_FOOTER }, updatedAt: 1, updatedByEmail: 'admin@example.com' }));
		expect((await t.query(internal.settings.settings.effective, {})).email.footer).toBe('');
	});

	it.each([
		[{ business: { contactEmail: 'not-an-email' } }, 'Enter a valid email address.'],
		[{ business: { checkInTime: '2pm' } }, 'Use 24-hour HH:mm'],
		[{ business: { checkOutTime: '24:00' } }, 'Use 24-hour HH:mm'],
		[{ business: { businessName: '   ' } }, 'Business name is required.'],
		[{ business: { tagline: 'x'.repeat(201) } }, 'Tagline must be 200 characters or fewer.'],
		[{ business: { timezone: 'Mars/Base' } }, 'IANA time zone'],
		[{ business: { currency: 'baht' } }, '3-letter code'],
		[{ business: { lineUrl: 'line.me/x' } }, 'https://'],
		[{ ai: { maxWords: 29 } }, 'Max words must be a whole number from 30 to 400.'],
		[{ ai: { maxWords: 401 } }, 'Max words'],
		[{ ai: { maxWords: 100.5 } }, 'Max words'],
		[{ ai: { extraInstructions: 'x'.repeat(2001) } }, 'Extra instructions must be'],
		[{ email: { ownerNotificationEmail: 'owner@' } }, 'Enter a valid email address.'],
		[{ email: { fromName: 'Evil <x@y.z>' } }, 'Remove < > "']
	])('rejects invalid input %j', async (input, message) => {
		const { admin } = await setup();
		await expect(admin.mutation(api.settings.settings.update, input)).rejects.toThrow(message);
	});

	it('requires an admin for get, update, channelHealth and serverConfig', async () => {
		const { t } = await setup();
		const other = t.withIdentity({ emailVerified: true, email: 'guest@example.com', tokenIdentifier: 'guest' });
		await expect(t.query(api.settings.settings.get, {})).rejects.toThrow('Not authenticated');
		await expect(other.query(api.settings.settings.get, {})).rejects.toThrow('Not authorized');
		await expect(other.mutation(api.settings.settings.update, { business: { businessName: 'X' } })).rejects.toThrow('Not authorized');
		await expect(other.query(api.settings.settings.channelHealth, {})).rejects.toThrow('Not authorized');
		await expect(other.query(api.settings.settings.serverConfig, {})).rejects.toThrow('Not authorized');
	});

	it('reports env presence as booleans', async () => {
		const { admin } = await setup();
		vi.stubEnv('RESEND_API_KEY', 're_secret');
		vi.stubEnv('STRIPE_SECRET_KEY', '');
		const config = await admin.query(api.settings.settings.serverConfig, {});
		expect(config.RESEND_API_KEY).toBe(true);
		expect(config.STRIPE_SECRET_KEY).toBe(false);
		expect(Object.values(config).every((value) => typeof value === 'boolean')).toBe(true);
	});

	it('exposes the default owner notification email only to owners and never to managers or publicly', async () => {
		const { t, admin } = await setup();
		vi.stubEnv('OWNER_NOTIFICATION_EMAIL', 'alerts@example.com');
		const branchId = await t.run(async (ctx) =>
			await ctx.db.insert('branches', {
				key: 'samui',
				name: 'Samui',
				slug: 'samui',
				state: 'active',
				issuer: { legalName: 'Co', taxId: '0105560000000', branchCode: '00000', address: 'Addr' },
				stateChangedAt: Date.now(),
				stateChangedByEmail: 'admin@example.com',
				revision: 1,
				createdAt: Date.now(),
				updatedAt: Date.now(),
			})
		);
		await t.run(async (ctx) => {
			await ctx.db.insert('staffGrants', {
				email: 'manager@example.com',
				tokenIdentifier: 'manager-token',
				role: 'manager',
				branchIds: [branchId],
				createdAt: Date.now(),
				updatedAt: Date.now(),
				updatedByEmail: 'admin@example.com',
			});
		});
		const manager = t.withIdentity({ emailVerified: true, email: 'manager@example.com', tokenIdentifier: 'manager-token' });

		const ownerSettings = await admin.query(api.settings.settings.get, {});
		expect(ownerSettings.defaultOwnerNotificationEmail).toBe('alerts@example.com');
		expect(ownerSettings.defaultOwnerNotificationConfigured).toBe(true);

		const managerSettings = await manager.query(api.settings.settings.get, {});
		expect(managerSettings.defaultOwnerNotificationEmail).toBeNull();
		expect(managerSettings.defaultOwnerNotificationConfigured).toBe(true);

		const pub = await t.query(api.settings.settings.publicProfile, {});
		expect(pub).not.toHaveProperty('defaultOwnerNotificationEmail');

		vi.stubEnv('OWNER_NOTIFICATION_EMAIL', '');
		const unconfigured = await admin.query(api.settings.settings.get, {});
		expect(unconfigured.defaultOwnerNotificationEmail).toBeNull();
		expect(unconfigured.defaultOwnerNotificationConfigured).toBe(false);
	});
});

describe('settings.channelHealth', () => {
	it('summarises webhook events and iCal sources per channel', async () => {
		const { t, admin } = await setup();
		const now = Date.now();
		await t.run(async (ctx) => {
			const base = { eventType: 'message' as const, processingStartedAt: now };
			const line = (status: 'replied' | 'failed' | 'received', createdAt: number, extra = {}) =>
				ctx.db.insert('channelEvents', { channel: 'line', ...base, eventKey: `${status}-${createdAt}`, status, createdAt, updatedAt: createdAt, ...extra });
			await line('replied', now - 3 * DAY, { processedAt: now - 3 * DAY + 500 });
			await line('failed', now - 2 * 3_600_000, { error: 'LINE 500' });
			await line('failed', now - 3 * DAY, { error: 'older' });
			await line('failed', now - 10 * DAY, { error: 'too old' });
			await line('received', now - 60_000);
			const propertyId = await ctx.db.insert('properties', {
				slug: 'villa', name: 'Pool Villa', tagline: '', description: '', pricePerNight: 10000, currency: 'THB',
				maxGuests: 2, bedrooms: 1, bathrooms: 1, area: 40, images: [], amenities: [], tourRoomIds: [],
				directDiscountPercent: 1000, status: 'active'
			});
			await ctx.db.insert('icalSources', {
				propertyId, platform: 'airbnb', icalUrl: 'https://example.com/a.ics', lastSyncedAt: now - 1000, lastSyncError: 'Feed returned 404'
			});
		});

		const health = await admin.query(api.settings.settings.channelHealth, {});
		const line = health.channels.find((channel) => channel.channel === 'line');
		expect(line).toMatchObject({
			lastEventAt: now - 60_000,
			lastRepliedAt: now - 3 * DAY + 500,
			failed24h: 1,
			failed7d: 2,
			failedCapped: false,
			latestError: { message: 'LINE 500' }
		});
		expect(health.channels.map((channel) => channel.channel)).toEqual(['line', 'facebook', 'instagram', 'whatsapp']);
		expect(health.channels.find((channel) => channel.channel === 'whatsapp')).toMatchObject({
			lastEventAt: null, lastRepliedAt: null, failed24h: 0, failed7d: 0, latestError: null
		});
		expect(health.ical).toEqual([
			expect.objectContaining({ propertyName: 'Pool Villa', platform: 'airbnb', lastSyncError: 'Feed returned 404' })
		]);
	});
});

describe('setup checklist', () => {
	it('says what the AI of each use is missing, to admins only and never with a key', async () => {
		const { t, admin } = await setup();
		const { aiModels, serverConfig, setupChecklist } = api.settings.settings;
		const ready = async () => {
			const { AI_GUEST_MODEL, AI_STAFF_MODEL } = await admin.query(serverConfig, {});
			return [(await admin.query(setupChecklist, {})).aiProblem, AI_GUEST_MODEL, AI_STAFF_MODEL];
		};
		vi.stubEnv('ANTHROPIC_API_KEY', 'claude-secret');
		expect(await ready()).toEqual(['OPENROUTER_API_KEY is missing', false, false]);
		vi.stubEnv('AI_GUEST_MODEL', 'claude-haiku-5-5');
		expect(await ready()).toEqual([null, true, false]);
		vi.stubEnv('AI_GUEST_MODEL', 'openai:gpt-6-luna');
		vi.stubEnv('AI_STAFF_MODEL', 'anthropic:claude-haiku-5-5');
		expect(await ready()).toEqual(['OPENAI_API_KEY is missing', false, true]);
		// Planning questions have a model of their own: guest chat answers, and the checklist still says what is missing.
		vi.stubEnv('AI_GUEST_MODEL', '');
		vi.stubEnv('AI_SIMPLE_MODEL', 'claude-haiku-5-5');
		vi.stubEnv('AI_COMPLEX_MODEL', 'openai:gpt-6.2-sol');
		expect(await ready()).toEqual(['OPENAI_API_KEY is missing', true, true]);
		vi.stubEnv('AI_GUEST_MODEL', 'openai:gpt-6-luna');
		const models = await admin.query(aiModels, {});
		expect(models).toMatchObject({ guest: { model: 'gpt-6-luna', provider: 'OpenAI', problem: 'OPENAI_API_KEY is missing' }, staff: { model: 'claude-haiku-5-5', provider: 'Anthropic', problem: null }, fastReplies: false });
		expect(JSON.stringify(models)).not.toContain('claude-secret');
		await expect(t.query(aiModels, {})).rejects.toThrow();
	});

	it('reports env keys, villa readiness, iCal sync, saved profile and replied channels', async () => {
		const { t, admin } = await setup();
		expect(await admin.query(api.settings.settings.setupChecklist, {})).toMatchObject({
			aiProblem: 'OPENROUTER_API_KEY is missing', email: false, stripe: false, messagingImageSecret: false, villaReady: false, icalSynced: false, profileSaved: false,
			channelsReplied: { line: false, facebook: false, instagram: false, whatsapp: false }
		});

		vi.stubEnv('AI_API_KEY', 'k');
		vi.stubEnv('RESEND_API_KEY', 'k');
		vi.stubEnv('STRIPE_SECRET_KEY', 'k');
		const now = Date.now();
		await t.run(async (ctx) => {
			const propertyId = await ctx.db.insert('properties', {
				slug: 'villa', name: 'Pool Villa', tagline: '', description: '', pricePerNight: 10000, currency: 'THB',
				maxGuests: 2, bedrooms: 1, bathrooms: 1, area: 40, images: ['https://example.com/a.webp'], amenities: [], tourRoomIds: [],
				directDiscountPercent: 0, status: 'active'
			});
			await ctx.db.insert('icalSources', { propertyId, platform: 'airbnb', icalUrl: 'https://example.com/a.ics', lastSyncedAt: now });
			await ctx.db.insert('channelEvents', { channel: 'line',
				eventKey: 'e1', eventType: 'message', status: 'replied', createdAt: now, updatedAt: now, processingStartedAt: now
			});
		});
		await admin.mutation(api.settings.settings.update, { business: { businessName: 'Sea Breeze' } });
		expect(await admin.query(api.settings.settings.setupChecklist, {})).toMatchObject({
			aiProblem: null, email: false, stripe: false, villaReady: true, icalSynced: true, profileSaved: true,
			channelsReplied: { line: true, facebook: false }
		});
		await expect(t.query(api.settings.settings.setupChecklist, {})).rejects.toThrow();
	});

	it('says which finished features are on as yes or no, never a variable’s value', async () => {
		const { t, admin } = await setup();
		const read = () => admin.query(api.settings.settings.setupChecklist, {});
		const before = (await read()).switchedOn;
		expect(Object.values(before)).toEqual(Array(12).fill(false));
		vi.stubEnv('STAFF_PAY_ENABLED', 'true');
		vi.stubEnv('ASK_AI_ENABLED', '1');
		expect((await read()).switchedOn).toMatchObject({ staffPay: true, askAi: true, customerVisit: false });
		await expect(t.query(api.settings.settings.setupChecklist, {})).rejects.toThrow();
	});

	it('remembers what the resort does not use, and takes it back, for who runs the team', async () => {
		const { t, admin } = await setup();
		const { setSetupUse, setupChecklist } = api.settings.settings;
		const notUsed = async () => (await admin.query(setupChecklist, {})).notUsed;
		await admin.mutation(setSetupUse, { item: 'products', used: false });
		// That made the settings row; nobody saved the business details yet.
		expect((await admin.query(setupChecklist, {})).profileSaved).toBe(false);
		await admin.mutation(setSetupUse, { item: 'spa', used: false });
		await admin.mutation(setSetupUse, { item: 'spa', used: false });
		expect(await notUsed()).toEqual(['products', 'spa']);
		await admin.mutation(setSetupUse, { item: 'products', used: true });
		expect(await notUsed()).toEqual(['spa']);
		await expect(t.mutation(setSetupUse, { item: 'spa', used: true })).rejects.toThrow();
		expect(await notUsed()).toEqual(['spa']);
	});

	it('sends a test email to the owner address, or explains what is missing', async () => {
		const { t, admin } = await setup();
		expect(await admin.action(api.settings.emails.sendTestEmail, {})).toMatchObject({ ok: false, to: 'admin@example.com' });

		vi.stubEnv('RESEND_API_KEY', 're_test');
		vi.stubEnv('EMAIL_FROM', 'bookings@example.com');
		vi.stubEnv('OWNER_NOTIFICATION_EMAIL', 'owner@example.com');
		const sent: Array<{ to: string; subject: string }> = [];
		vi.stubGlobal('fetch', vi.fn(async (_url: string, init?: RequestInit) => {
			sent.push(JSON.parse(String(init?.body ?? '{}')));
			return new Response(JSON.stringify({ id: 'email_1' }), { status: 200, headers: { 'Content-Type': 'application/json' } });
		}));
		expect(await admin.action(api.settings.emails.sendTestEmail, { expectedRecipient: 'previous@example.com' })).toMatchObject({ ok: false, to: 'previous@example.com' });
		expect(sent).toEqual([]);
		expect(await admin.action(api.settings.emails.sendTestEmail, {})).toMatchObject({ ok: true, to: 'owner@example.com' });
		expect(sent).toEqual([expect.objectContaining({ to: 'owner@example.com' })]);
		await expect(t.action(api.settings.emails.sendTestEmail, {})).rejects.toThrow();
	});
});

describe('settings in the AI prompt', () => {
	it('uses saved business name, policy, times, tone and word limit, and per-villa discounts', async () => {
		vi.useFakeTimers();
		const { t, admin } = await setup();
		vi.stubEnv('AI_API_KEY', 'test-key');
		vi.stubEnv('AI_API_BASE_URL', 'https://ai.example.test/v1');
		await admin.mutation(api.settings.settings.update, {
			business: { businessName: 'Sea Breeze', cancellationPolicy: 'Free cancellation up to 7 days before arrival.', checkInTime: '15:00' },
			ai: { tone: 'cheerful and brief', maxWords: 90, extraInstructions: 'Always mention the sunset bar.' }
		});
		await t.run(async (ctx) => {
			await ctx.db.insert('properties', {
				slug: 'villa', name: 'Pool Villa', tagline: 'Pool', description: '', pricePerNight: 10000, currency: 'THB',
				maxGuests: 2, bedrooms: 1, bathrooms: 1, area: 40, images: [], amenities: [], tourRoomIds: [],
				directDiscountPercent: 1200, status: 'active'
			});
		});
		// Web chat routes straight to the concierge (no retired question-bank matching).
		const prompts: string[] = [];
		vi.stubGlobal('fetch', vi.fn(async (_url: string, init?: RequestInit) => {
			prompts.push(JSON.parse(String(init?.body ?? '{}')).messages?.[0]?.content ?? '');
			return new Response(JSON.stringify({ choices: [{ message: { content: 'Hello!' } }] }), {
				status: 200,
				headers: { 'Content-Type': 'application/json' }
			});
		}));
		const sessionId = await t.run(async (ctx) =>
			await ctx.db.insert('conversations', { guestTokenHash: fixtureGuestTokenHash, channel: 'web', visitorId: 'v1', lastSeenAt: Date.now(), createdAt: Date.now() })
		);

		await respondTest(t, { guestToken: fixtureGuestToken, sessionId, userMessage: 'Can I check live availability?' });
		const prompt = prompts.find((content) => content.includes('BUSINESS PROFILE')) ?? '';
		expect(prompt).toContain('Sea Breeze');
		expect(prompt).not.toContain('Auralis Cove Retreat');
		expect(prompt).toContain('Free cancellation up to 7 days before arrival.');
		expect(prompt).not.toContain('48 hours');
		// Prices and direct discounts come from the live tools, never baked into the prompt.
		expect(prompt).not.toContain('15%');
		expect(prompt).not.toContain('12%');
		expect(prompt).toContain('Prices and direct discounts must come from current tools');
		expect(prompt).toContain('Check-in from 15:00, check-out by 11:00');
		expect(prompt).toContain('Tone: cheerful and brief');
		expect(prompt).toContain('under 90 words');
		expect(prompt).toContain('Always mention the sunset bar.');
		// Finish the worker/alert jobs before the next test replaces the email fetch mock.
		await t.finishAllScheduledFunctions(() => vi.runAllTimers());
	});
});

describe('settings in emails', () => {
	it('uses the sender name, owner email and footer from settings with the EMAIL_FROM address', async () => {
		const { admin, t } = await setup();
		vi.stubEnv('RESEND_API_KEY', 're_test');
		vi.stubEnv('EMAIL_FROM', 'Old Name <bookings@example.com>');
		vi.stubEnv('OWNER_NOTIFICATION_EMAIL', 'env-owner@example.com');
		await admin.mutation(api.settings.settings.update, {
			email: { fromName: 'Sea Breeze Team', ownerNotificationEmail: 'owner@example.com', footer: 'See you soon' }
		});
		const sent: Array<{ from: string; to: string | string[]; html: string }> = [];
		vi.stubGlobal('fetch', vi.fn(async (_url: string, init?: RequestInit) => {
			sent.push(JSON.parse(String(init?.body ?? '{}')));
			return new Response(JSON.stringify({ id: 'email_1' }), { status: 200, headers: { 'Content-Type': 'application/json' } });
		}));
		vi.useFakeTimers();
		try {
			await t.run(async (ctx) => {
				const propertyId = await ctx.db.insert('properties', {
					slug: 'pool-villa', name: 'Pool Villa', tagline: '', description: '', pricePerNight: 10000, currency: 'THB', maxGuests: 2,
					bedrooms: 1, bathrooms: 1, area: 40, images: [], amenities: [], tourRoomIds: [], directDiscountPercent: 0, status: 'active',
				});
				const bookingId = await insertFixture(ctx, 'bookings', {
					propertyId, guestName: 'Guest', guestEmail: 'guest@example.com', guestPhone: '123', checkIn: '2026-10-01', checkOut: '2026-10-03',
					guests: 2, nights: 2, subtotal: 20000, discountAmount: 0, total: 20000, currency: 'THB', paymentStatus: 'paid', status: 'confirmed', createdAt: Date.now(),
				});
				await queueBookingEmails(ctx, (await ctx.db.get(bookingId))!);
			});
			await t.finishAllScheduledFunctions(vi.runAllTimers);
		} finally { vi.useRealTimers(); }

		const owner = sent.find((mail) => mail.to === 'owner@example.com')!;
		const guest = sent.find((mail) => mail.to === 'guest@example.com')!;
		expect(owner.from).toBe('"Sea Breeze Team" <bookings@example.com>');
		expect(guest.from).toBe('"Sea Breeze Team" <bookings@example.com>');
		expect(guest.html).toContain('See you soon');
		expect(guest.html).not.toContain('Spin & Stay');
	});
});

describe('Fast replies setting', () => {
	it('is off by default, sends the Fast tier to OpenAI when on, and is recorded and restorable in history', async () => {
		const { t, admin } = await setup();
		vi.stubEnv('AI_API_KEY', 'test-key');
		vi.stubEnv('AI_API_BASE_URL', 'https://api.openai.com/v1');
		expect((await admin.query(api.settings.settings.get, {})).ai.fastReplies).toBe(false);
		const tiers: unknown[] = [];
		vi.stubGlobal('fetch', vi.fn(async (_url: string, init?: RequestInit) => {
			const body = JSON.parse(String(init?.body ?? '{}'));
			tiers.push(body.service_tier);
			return openAiSays({ text: 'Hello!', tier: 'fast' }, body);
		}));
		const ask = async (visitorId: string) => {
			const sessionId = await t.run(async (ctx) =>
				await ctx.db.insert('conversations', { guestTokenHash: fixtureGuestTokenHash, channel: 'web', visitorId, lastSeenAt: Date.now(), createdAt: Date.now() })
			);
			await respondTest(t, { guestToken: fixtureGuestToken, sessionId, userMessage: 'Tell me about the villas.' });
		};
		await ask('v-standard');
		expect(tiers).toEqual([undefined]);

		await admin.mutation(api.settings.settings.update, { ai: { fastReplies: true } });
		expect((await admin.query(api.settings.settings.get, {})).ai.fastReplies).toBe(true);
		await ask('v-fast');
		expect(tiers).toEqual([undefined, 'fast']);

		const change = await t.run(ctx => ctx.db.query('recordChanges').withIndex('by_entityType_and_entityId_and_recordedAt', q => q.eq('entityType', 'settings').eq('entityId', 'default')).order('desc').first());
		if (!change) throw new Error('Missing settings history');
		expect(change).toMatchObject({ before: { ai: { fastReplies: false } }, after: { ai: { fastReplies: true } } });
		const restored = await admin.mutation(api.settings.settings.restore, { historyId: change._id, expectedRevision: 1, side: 'before' });
		expect(restored.ai.fastReplies).toBe(false);
	});

	it('rejects a non-boolean value', async () => {
		const { admin } = await setup();
		await expect(admin.mutation(api.settings.settings.update, { ai: { fastReplies: 'yes' as unknown as boolean } })).rejects.toThrow();
	});
});

describe('W10a guest info switches and public payment methods', () => {
	it('keeps guestFaq and guestPolicyPanels off by default, updates them with history, and restores cleanly', async () => {
		const { t, admin } = await setup();
		expect(await t.query(api.settings.settings.publicProfile, {})).toMatchObject({
			guestFaq: false,
			guestPolicyPanels: false,
		});
		expect(await admin.query(api.settings.settings.get, {})).toMatchObject({
			guestFaq: false,
			guestPolicyPanels: false,
		});

		await admin.mutation(api.settings.settings.update, {
			switches: { guestFaq: true, guestPolicyPanels: true },
		});
		expect(await t.query(api.settings.settings.publicProfile, {})).toMatchObject({
			guestFaq: true,
			guestPolicyPanels: true,
		});

		const latest = await t.run(ctx =>
			ctx.db.query('recordChanges')
				.withIndex('by_entityType_and_entityId_and_recordedAt', q => q.eq('entityType', 'settings').eq('entityId', 'default'))
				.order('desc')
				.first(),
		);
		if (!latest) throw new Error('Expected settings history row');
		expect(latest.before).toMatchObject({ guestFaq: false, guestPolicyPanels: false });
		expect(latest.after).toMatchObject({ guestFaq: true, guestPolicyPanels: true });

		await admin.mutation(api.settings.settings.restore, { historyId: latest._id, expectedRevision: 1, side: 'before' });
		expect(await t.query(api.settings.settings.publicProfile, {})).toMatchObject({
			guestFaq: false,
			guestPolicyPanels: false,
		});
	});

	it('reports only switched-on and ready public payment methods from publicSwitches without leaking secrets', async () => {
		const { t, admin } = await setup();
		vi.stubEnv('STRIPE_SECRET_KEY', '');
		vi.stubEnv('STRIPE_WEBHOOK_SECRET', '');
		expect(await t.query(api.settings.guestPayments.publicSwitches, {})).toEqual({
			rememberGuestDetails: false,
			paymentMethods: [],
		});

		vi.stubEnv('STRIPE_SECRET_KEY', 'sk_test_w10a');
		vi.stubEnv('STRIPE_WEBHOOK_SECRET', 'whsec_w10a');
		vi.stubEnv('SITE_URL', 'https://example.com');
		// Stripe being connected offers nothing by itself: card has its own switch and test.
		expect(await t.query(api.settings.guestPayments.publicSwitches, {})).toEqual({
			rememberGuestDetails: false,
			paymentMethods: [],
		});

		// Adding the primary resort branch and enabling bank transfer with a saved account adds 'transfer'.
		await t.run(async (ctx) => {
			await ctx.db.insert('branches', {
				key: PRIMARY_BRANCH.key,
				name: PRIMARY_BRANCH.name,
				slug: PRIMARY_BRANCH.slug,
				state: 'active',
				issuer: { legalName: 'Co', taxId: '0105560000000', branchCode: '00000', address: 'Addr' },
				stateChangedAt: Date.now(),
				stateChangedByEmail: 'admin@example.com',
				revision: 1,
				createdAt: Date.now(),
				updatedAt: Date.now(),
			});
		});
		await admin.mutation(api.settings.guestPayments.update, {
			expectedRevision: 0,
			stayGuestTransfer: true,
			transferAccount: { bankName: 'Kasikornbank', accountName: 'Auralis Co', accountNumber: '123-4-56789-0' },
			stripeHostedPromptPay: true,
			stripeHostedCard: true,
		});
		// PromptPay and card are still in trial (unproven), so only transfer is public.
		const withTransfer = await t.query(api.settings.guestPayments.publicSwitches, {});
		expect(withTransfer).toEqual({
			rememberGuestDetails: false,
			paymentMethods: ['transfer'],
		});
		expect(JSON.stringify(withTransfer)).not.toContain('123-4-56789-0');
		expect(JSON.stringify(withTransfer)).not.toContain('Kasikornbank');

		// Switching transfer off immediately removes 'transfer' from publicMethods.
		await admin.mutation(api.settings.guestPayments.update, {
			expectedRevision: 1,
			stayGuestTransfer: false,
		});
		expect(await t.query(api.settings.guestPayments.publicSwitches, {})).toEqual({
			rememberGuestDetails: false,
			paymentMethods: [],
		});

		// Confirmed PromptPay is advertised only once the unpaid stay hold is >= 60 minutes.
		const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode('stripe-config:v1:sk_test_w10a'));
		const configKey = Array.from(new Uint8Array(digest).slice(0, 8), (b) => b.toString(16).padStart(2, '0')).join('');
		await t.run(async (ctx) => {
			const row = await ctx.db.query('siteSettings').withIndex('by_key', (q) => q.eq('key', 'default')).unique();
			if (!row?.guestPaymentConfig) throw new Error('expected siteSettings row');
			await ctx.db.patch(row._id, {
				guestPaymentConfig: {
					...row.guestPaymentConfig,
					stripeCardProof: { configKey, paymentIntentId: 'pi_test_2', amountMinor: 1000, provedAt: Date.now(), confirmedAt: Date.now(), confirmedBy: 'admin@example.com' },
					stripeHostedPromptPay: true,
					stripePromptPayProof: {
						configKey,
						paymentIntentId: 'pi_test_1',
						apiVersion: '2026-11-18.endive',
						amountMinor: 1000,
						provedAt: Date.now(),
						confirmedAt: Date.now(),
						confirmedBy: 'admin@example.com',
					},
				},
			});
		});
		// Default hold is 30 min (< 60), so promptpay stays omitted.
		expect(await t.query(api.settings.guestPayments.publicSwitches, {})).toEqual({
			rememberGuestDetails: false,
			paymentMethods: ['card'],
		});
		// Raising unpaidHoldMinutes to 60 exposes promptpay.
		await admin.mutation(api.settings.settings.update, { bookingRules: { unpaidHoldMinutes: 60 } });
		expect(await t.query(api.settings.guestPayments.publicSwitches, {})).toEqual({
			rememberGuestDetails: false,
			paymentMethods: ['promptpay', 'card'],
		});
	});
});

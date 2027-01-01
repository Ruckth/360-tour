import { settingsPublicProfileResult } from './validators';
import { ConvexError, v } from 'convex/values';
import { adminQuery, internalQuery, publicQuery, staffAccess, staffMutation, type MutationCtx, type QueryCtx } from '../auth/model';
import { BOOKING_RULE_DEFAULTS, bookingRulesValidator, BUSINESS_FIELDS, hasOwnCancellationPolicy, LATER_BOOKING_RULES, LIVE_POLICY_ERROR, mergeSiteSettings, publicBookingRules, resolveBookingRules, siteModeValidator, validateSettingsInput, type BookingRules, type EffectiveSettings, type GuestInfoSwitches, type GuestSwitches, type SettingsInput, type SiteMode } from '../shared/siteSettings';
import { guestPolicyFrom, policyChanged } from '../shared/guestPolicy';
import { cardReadiness, guestStripeKey } from '../bookings/model';
import { channelAiOn, getEffectiveSettings, getSiteSettingsRow, readGuestPayments } from './model';
import { CHAT_APPS, CHAT_CHANNEL_LABELS, CHAT_REPLY_LIMIT_RANGES, chatAppValidator, chatReplyLimitsValidator, resolveChatReplyLimits, type ChatReplyLimits } from '../shared/siteSettings';
import { refuse } from '../shared/refuse';
import { appendRecordHistory, settingsSnapshot } from '../audit/model';
import { aiOverview } from './aiProviders';
import { flags, readEnv, runtimeEnv, type EnvName } from '../lib/env';
import { OPTIONAL_SETUP } from '../shared/siteSettings';
import { readyPayMethods } from './guestPayments';
import { scheduleContactPagesInvalidation } from '../catalog/model';
import { realPictures } from '../shared/pictures';

const text = v.optional(v.string());

/** What every guest page's first view shows from these settings; its cached copies are cleared when this changes. */
const publicContacts = (s: EffectiveSettings) => JSON.stringify([s.businessName, s.contactEmail, s.contactPhone, s.whatsapp, s.lineId, s.lineUrl, s.address, s.mapsUrl, guestPolicyFrom(s).cancellationText]);

export const get = adminQuery({
	args: {},
	handler: async (
		ctx
	): Promise<
		EffectiveSettings & {
			revision: number;
			defaultOwnerNotificationEmail: string | null;
			defaultOwnerNotificationConfigured: boolean;
		}
	> => {
		const [row, access] = await Promise.all([getSiteSettingsRow(ctx), staffAccess(ctx)]);
		const envOwnerEmail = readEnv('OWNER_NOTIFICATION_EMAIL')?.trim() || null;
		return {
			...mergeSiteSettings(row),
			revision: row?.revision ?? 0,
			defaultOwnerNotificationEmail: access.capabilities.settings ? envOwnerEmail : null,
			defaultOwnerNotificationConfigured: Boolean(envOwnerEmail)
		};
	}
});

/** Settings for server-side code (actions such as emails and the AI concierge). */
export const effective = internalQuery({
	args: {},
	handler: async (ctx): Promise<EffectiveSettings & { cardForGuests: boolean }> => ({
		...(await getEffectiveSettings(ctx)),
		/** Whether the chat may speak of paying by card: only once every guest is offered it. */
		cardForGuests: cardReadiness(await readGuestPayments(ctx), await guestStripeKey()) === 'on',
	})
});

/** Non-sensitive profile fields, the guest policy (times, cancellation text, hold) and the guest switches; safe for any visitor. */
export const publicProfile = publicQuery({
  returns: settingsPublicProfileResult,
  reason: "Anonymous site profile with explicitly listed public settings.",
	args: {},
	handler: async (ctx) => {
		const s = await getEffectiveSettings(ctx);
		// A number or LINE nobody saved is blank here, not the stand-in: a guest would write to a stranger.
		const saved = (field: 'contactPhone' | 'whatsapp' | 'lineId' | 'lineUrl') => s.demoDefaultFields?.includes(field) ? '' : s[field];
		return {
			businessName: s.businessName,
			tagline: s.tagline,
			contactEmail: s.contactEmail,
			contactPhone: saved('contactPhone'),
			whatsapp: saved('whatsapp'),
			lineId: saved('lineId'),
			lineUrl: saved('lineUrl'),
			address: s.address,
			mapsUrl: s.mapsUrl,
			currency: s.currency,
			timezone: s.timezone,
			checkInTime: s.checkInTime,
			checkOutTime: s.checkOutTime,
			bookingRules: publicBookingRules(s.bookingRules),
			guestPolicy: guestPolicyFrom(s),
			siteMode: s.siteMode,
			allInRates: s.allInRates,
			guestFaq: s.guestFaq,
			guestPolicyPanels: s.guestPolicyPanels
		};
	}
});

export const update = staffMutation({
  capability: 'manageTeam',
	args: {
		expectedRevision: v.optional(v.number()),
		bookingRules: v.optional(bookingRulesValidator),
		chatReplyLimits: v.optional(chatReplyLimitsValidator),
		business: v.optional(
			v.object({
				businessName: text,
				tagline: text,
				contactEmail: text,
				contactPhone: text,
				whatsapp: text,
				lineId: text,
				lineUrl: text,
				address: text,
				mapsUrl: text,
				currency: text,
				timezone: text,
				checkInTime: text,
				checkOutTime: text,
				cancellationPolicy: text
			})
		),
		ai: v.optional(v.object({ tone: text, extraInstructions: text, maxWords: v.optional(v.number()), fastReplies: v.optional(v.boolean()) })),
		email: v.optional(v.object({ fromName: text, ownerNotificationEmail: text, footer: text })),
		/** W11 + W10a guest switches (shared/siteSettings); omitted fields stay as they are. */
		switches: v.optional(v.object({
			siteMode: v.optional(siteModeValidator),
			allInRates: v.optional(v.boolean()),
			guestFaq: v.optional(v.boolean()),
			guestPolicyPanels: v.optional(v.boolean())
		}))
	},
	handler: async (ctx, args) => {
		const admin = ctx.staff;
		const { business, ai, email, bookingRules, chatReplyLimits, errors } = validateSettingsInput(args);
		const firstError = Object.values(errors)[0];
		if (firstError) refuse('refused', firstError);

		const row = await getSiteSettingsRow(ctx);
		if (args.expectedRevision !== undefined && args.expectedRevision !== (row?.revision ?? 0)) refuse('refused', 'Settings changed. Review the latest configuration and try again.');
		const before = mergeSiteSettings(row);
		if (args.switches?.siteMode !== undefined || business?.cancellationPolicy !== undefined)
			assertLivePolicy(args.switches?.siteMode ?? before.siteMode, business?.cancellationPolicy ?? before.cancellationPolicy);
		const fields = {
			revision: (row?.revision ?? 0) + 1,
			...business,
			...(chatReplyLimits ? { chatReplyLimits: { ...row?.chatReplyLimits, ...chatReplyLimits } } : {}),
			...(bookingRules ? { bookingRules: { ...row?.bookingRules, ...bookingRules } } : {}),
			...(ai ? { ai: { ...row?.ai, ...ai } } : {}),
			...(email ? { email: { ...row?.email, ...email } } : {}),
			...definedSwitches(args.switches),
			updatedAt: Date.now(),
			updatedByEmail: admin.email
		};
		if (row) await ctx.db.patch(row._id, fields);
		else await ctx.db.insert('siteSettings', { key: 'default', ...fields });
		await bumpPolicyRevision(ctx, before);
		const after = await getEffectiveSettings(ctx);
		if (publicContacts(before) !== publicContacts(after)) await scheduleContactPagesInvalidation(ctx);
		await appendRecordHistory(ctx, { entityType: 'settings', entityId: 'default', actor: admin.email, kind: 'updated', before: settingsSnapshot(before), after: settingsSnapshot(after),
		 ...(ai?.extraInstructions !== undefined && ai.extraInstructions !== before.ai.extraInstructions ? { reason: 'AI instructions changed; instruction text is excluded from history.' } : {}) });
		return null;
	}
});

/** Restore a selected safe snapshot as a new validated revision. Never touches AI instructions/provider configuration. */
export const restore = staffMutation({
  capability: 'manageTeam',
	args: {
		historyId: v.id('recordChanges'),
		expectedRevision: v.number(),
		side: v.union(v.literal('before'), v.literal('after'))
	},
	handler: async (ctx, args) => {
		const admin = ctx.staff;
		const row = await getSiteSettingsRow(ctx);
		if (args.expectedRevision !== (row?.revision ?? 0))
			refuse('refused', 'Settings changed. Review the latest configuration and try again.');
		const event = await ctx.db.get(args.historyId);
		if (!event || event.entityType !== 'settings' || event.entityId !== 'default')
			refuse('not_found', 'Settings history not found');
		const saved: unknown = event[args.side];
		if (!saved || typeof saved !== 'object') refuse('refused', 'This entry has no restorable configuration');
		const source = saved as Record<string, unknown>;
		const business: Record<string, string> = {};
		for (const field of BUSINESS_FIELDS) {
			// Snapshots from before the map link keep the current one.
			if (field === 'mapsUrl' && source[field] === undefined) continue;
			if (typeof source[field] !== 'string') refuse('refused', 'Incomplete settings snapshot');
			business[field] = source[field];
		}

		const ai = source.ai as Record<string, unknown> | undefined;
		const email = source.email as Record<string, unknown> | undefined;
		if (
			!ai ||
			typeof ai.tone !== 'string' ||
			typeof ai.maxWords !== 'number' ||
			!email ||
			['fromName', 'ownerNotificationEmail', 'footer'].some((key) => typeof email[key] !== 'string')
		)
			refuse('refused', 'Incomplete settings snapshot');
		let rules: BookingRules = resolveBookingRules(null);
		if (source.bookingRules && typeof source.bookingRules === 'object') {
			const savedRules = source.bookingRules as Record<string, unknown>;
			const read = Object.fromEntries((Object.keys(BOOKING_RULE_DEFAULTS) as (keyof BookingRules)[]).map(key => {
				if (savedRules[key] === undefined && LATER_BOOKING_RULES.includes(key)) return [key, BOOKING_RULE_DEFAULTS[key]];
				if (typeof savedRules[key] !== typeof BOOKING_RULE_DEFAULTS[key]) refuse('refused', 'Incomplete booking rules snapshot');
				return [key, savedRules[key]];
			}));
			rules = read as BookingRules;
		}
		const limits = resolveChatReplyLimits(null);
		if (source.chatReplyLimits !== undefined) {
			if (!source.chatReplyLimits || typeof source.chatReplyLimits !== 'object') refuse('refused', 'Incomplete reply limits snapshot');
			const savedLimits = source.chatReplyLimits as Record<string, unknown>;
			for (const key of Object.keys(CHAT_REPLY_LIMIT_RANGES) as (keyof ChatReplyLimits)[]) {
				if (typeof savedLimits[key] !== 'number') refuse('refused', 'Incomplete reply limits snapshot');
				limits[key] = savedLimits[key];
			}
		}
		const input: SettingsInput = {
			chatReplyLimits: limits,
			// History predating booking rules restores their built-in defaults.
			bookingRules: rules,
			business,
			// Snapshots from before Fast replies existed restore its default (off).
			ai: { tone: ai.tone, maxWords: ai.maxWords, fastReplies: typeof ai.fastReplies === 'boolean' ? ai.fastReplies : false },
			email: {
				fromName: email.fromName as string,
				ownerNotificationEmail: email.ownerNotificationEmail as string,
				footer: email.footer as string
			}
		};
		const clean = validateSettingsInput(input);
		const problem = Object.values(clean.errors)[0];
		if (problem) refuse('refused', problem);
		const current = mergeSiteSettings(row);
		assertLivePolicy(savedSwitches(source).siteMode ?? current.siteMode, clean.business?.cancellationPolicy ?? current.cancellationPolicy);
		const before = settingsSnapshot(current);
		const fields = {
			...clean.business,
			bookingRules: clean.bookingRules,
			chatReplyLimits: clean.chatReplyLimits,
			ai: { ...row?.ai, ...clean.ai },
			email: { ...row?.email, ...clean.email },
			// Snapshots from before the guest switches keep the current ones.
			...definedSwitches(savedSwitches(source)),
			revision: (row?.revision ?? 0) + 1,
			updatedAt: Date.now(),
			updatedByEmail: admin.email
		};
		if (row) await ctx.db.patch(row._id, fields);
		else await ctx.db.insert('siteSettings', { key: 'default', ...fields });
		await bumpPolicyRevision(ctx, current);
		if (publicContacts(current) !== publicContacts(await getEffectiveSettings(ctx))) await scheduleContactPagesInvalidation(ctx);
		await appendRecordHistory(ctx, {
			entityType: 'settings',
			entityId: 'default',
			actor: admin.email,
			kind: 'restored',
			before,
			after: settingsSnapshot(await getEffectiveSettings(ctx)),
			reason: 'Restored safe configuration from a history entry; AI instructions are retained.'
		});
		return { ...(await getEffectiveSettings(ctx)), revision: fields.revision };
	}
});

/** Refuses a write that would leave the site live without the owner's own cancellation policy. A ConvexError, so production shows owners the reason. */
function assertLivePolicy(siteMode: SiteMode, policy: string) {
	if (siteMode === 'live' && !hasOwnCancellationPolicy(policy)) throw new ConvexError(LIVE_POLICY_ERROR);
}

type AllGuestSwitches = GuestSwitches & GuestInfoSwitches;

/** Only the switches given; an omitted one keeps its saved value. */
function definedSwitches(input: Partial<AllGuestSwitches> | undefined): Partial<AllGuestSwitches> {
	return Object.fromEntries(Object.entries(input ?? {}).filter(([, value]) => value !== undefined));
}

/** The switches a history snapshot recorded, when it has them. */
function savedSwitches(source: Record<string, unknown>): Partial<AllGuestSwitches> {
	return {
		...(source.siteMode === 'demo' || source.siteMode === 'live' ? { siteMode: source.siteMode } : {}),
		...(typeof source.allInRates === 'boolean' ? { allInRates: source.allInRates } : {}),
		...(typeof source.guestFaq === 'boolean' ? { guestFaq: source.guestFaq } : {}),
		...(typeof source.guestPolicyPanels === 'boolean' ? { guestPolicyPanels: source.guestPolicyPanels } : {}),
	};
}

/** After a Settings write: a new policy revision when a guest would read different facts, so reviews made before it are asked again. */
async function bumpPolicyRevision(ctx: MutationCtx, before: EffectiveSettings) {
	const row = await getSiteSettingsRow(ctx);
	if (row && policyChanged(guestPolicyFrom(before), guestPolicyFrom(mergeSiteSettings(row)))) {
		await ctx.db.patch(row._id, { policyRevision: before.policyRevision + 1 });
	}
}

const DAY_MS = 86_400_000;

const FAILED_SCAN_LIMIT = 500;

const CHANNEL_TABLES = {
	line: 'channelEvents',
	facebook: 'channelEvents',
	instagram: 'channelEvents',
	whatsapp: 'channelEvents'
} as const;

export type ChannelKey = keyof typeof CHANNEL_TABLES;

async function channelStats(ctx: QueryCtx, channel: ChannelKey, now: number) {
	const byStatus = (status: 'replied' | 'failed') =>
		ctx.db.query('channelEvents').withIndex('by_channel_and_status_and_createdAt', (q) => q.eq('channel', channel).eq('status', status));
	const latest = await ctx.db.query('channelEvents').withIndex('by_channel_and_createdAt', q => q.eq('channel', channel)).order('desc').first();
	const replied = await byStatus('replied').order('desc').first();
	const latestFailure = await byStatus('failed').order('desc').first();
	// Bounded: counts stop at FAILED_SCAN_LIMIT (the UI shows "500+").
	const failedWeek = await ctx.db
		.query('channelEvents')
		.withIndex('by_channel_and_status_and_createdAt', (q) => q.eq('channel', channel).eq('status', 'failed').gte('createdAt', now - 7 * DAY_MS))
		.order('desc')
		.take(FAILED_SCAN_LIMIT);
	return {
		lastEventAt: latest?.createdAt ?? null,
		lastRepliedAt: replied ? (replied.processedAt ?? replied.updatedAt) : null,
		failed24h: failedWeek.filter((event) => event.createdAt >= now - DAY_MS).length,
		failed7d: failedWeek.length,
		failedCapped: failedWeek.length === FAILED_SCAN_LIMIT,
		latestError: latestFailure
			? { at: latestFailure.createdAt, message: latestFailure.error ?? 'No error message recorded' }
			: null
	};
}

/** Webhook activity per messaging channel plus iCal sync state. Env presence for the Vercel side comes from /api/admin/config-status. */
export const channelHealth = adminQuery({
	args: {},
	handler: async (ctx) => {
		// eslint-disable-next-line convex-queries/no-clock -- report: failures of the last day and week, as of when it was opened
		const now = Date.now();
		const channels = await Promise.all(
			(Object.keys(CHANNEL_TABLES) as ChannelKey[]).map(async (channel) => ({
				channel,
				...(await channelStats(ctx, channel, now))
			}))
		);
		const sources = (await ctx.db.query('icalSources').take(100)).filter((source) => !source.deletingAt);
		const ical = await Promise.all(
			sources.map(async (source) => ({
				_id: source._id,
				propertyName: (await ctx.db.get(source.propertyId))?.name ?? 'Deleted villa',
				platform: source.platform,
				lastSyncedAt: source.lastSyncedAt ?? null,
				lastSyncError: source.lastSyncError ?? null
			}))
		);
		return { channels, ical };
	}
});

/** Which connected chat apps the AI answers on; the others are staff only. */
export const channelAi = adminQuery({
	args: {},
	returns: v.object({ line: v.boolean(), whatsapp: v.boolean(), facebook: v.boolean(), instagram: v.boolean() }),
	handler: async (ctx) => {
		const [line, whatsapp, facebook, instagram] = await Promise.all(CHAT_APPS.map((app) => channelAiOn(ctx, app)));
		return { line, whatsapp, facebook, instagram };
	}
});

export const setChannelAi = staffMutation({
	capability: 'manageTeam',
	args: { channel: chatAppValidator, ai: v.boolean() },
	returns: v.null(),
	handler: async (ctx, { channel, ai }) => {
		const row = await getSiteSettingsRow(ctx);
		const fields = { channelAi: { ...row?.channelAi, [channel]: ai }, updatedAt: Date.now(), updatedByEmail: ctx.staff.email };
		if (row) await ctx.db.patch(row._id, fields);
		else await ctx.db.insert('siteSettings', { key: 'default', ...fields });
		const snapshot = settingsSnapshot(await getEffectiveSettings(ctx));
		await appendRecordHistory(ctx, { entityType: 'settings', entityId: 'default', actor: ctx.staff.email, kind: 'updated', before: snapshot, after: snapshot,
			reason: `${CHAT_CHANNEL_LABELS[channel]}: ${ai ? 'AI answers' : 'Staff only'}` });
		return null;
	}
});

/** The owner's "We don't use this" on a row of the setup list, and taking it back. */
export const setSetupUse = staffMutation({
	capability: 'manageTeam',
	args: { item: v.union(...OPTIONAL_SETUP.map((id) => v.literal(id))), used: v.boolean() },
	returns: v.null(),
	handler: async (ctx, { item, used }) => {
		const row = await getSiteSettingsRow(ctx);
		const others = (row?.setupNotUsed ?? []).filter((id) => id !== item);
		const fields = { setupNotUsed: used ? others : [...others, item], updatedAt: Date.now(), updatedByEmail: ctx.staff.email };
		if (row) await ctx.db.patch(row._id, fields);
		else await ctx.db.insert('siteSettings', { key: 'default', ...fields });
		return null;
	}
});

/** Which Convex environment variables are set. Values never leave the server. */
export const serverConfig = adminQuery({
	args: {},
	handler: async () => {
		const set = (name: EnvName) => Boolean(readEnv(name)?.trim());
		const { guest, staff } = aiOverview();
		return {
			// Not the setting alone: its provider must have a key too.
			AI_GUEST_MODEL: guest.problem === null,
			AI_STAFF_MODEL: staff.problem === null,
			RESEND_API_KEY: set('RESEND_API_KEY'),
			EMAIL_FROM: set('EMAIL_FROM'),
			OWNER_NOTIFICATION_EMAIL: set('OWNER_NOTIFICATION_EMAIL'),
			STRIPE_SECRET_KEY: set('STRIPE_SECRET_KEY'),
			STRIPE_WEBHOOK_SECRET: set('STRIPE_WEBHOOK_SECRET'),
			MESSAGING_IMAGE_SECRET: set('MESSAGING_IMAGE_SECRET'),
			META_APP_ID: set('META_APP_ID')
		};
	}
});

/** Settings > AI: the model of each use, why it is off, and which providers have a key. Never a key. */
export const aiModels = adminQuery({
	args: {},
	handler: async () => aiOverview()
});

/**
 * Convex-side facts for the setup checklist. Channel env vars live on Convex, so the UI combines
 * `channelsReplied` with /api/admin/config-status.
 */
export const setupChecklist = adminQuery({
	args: {},
	handler: async (ctx) => {
		// Channel names are checked by their full spelling, including per-channel ones.
		const set = (name: string) => Boolean(runtimeEnv()[name]?.trim());
		const active = await ctx.db
			.query('properties')
			.withIndex('by_status', (q) => q.eq('status', 'active'))
			.take(100);
		const sources = (await ctx.db.query('icalSources').take(100)).filter((source) => !source.deletingAt);
		const replied = async (channel: ChannelKey) =>
			(await ctx.db
				.query('channelEvents')
				.withIndex('by_channel_and_status_and_createdAt', (q) => q.eq('channel', channel).eq('status', 'replied'))
				.first()) !== null;
		const channelsReplied = {} as Record<ChannelKey, boolean>, channelsAi = {} as Record<ChannelKey, boolean>;
		for (const channel of Object.keys(CHANNEL_TABLES) as ChannelKey[]) {
			// Staff only: no reply of the AI to wait for, so a message that came in shows that it works.
			channelsAi[channel] = await channelAiOn(ctx, channel);
			channelsReplied[channel] = channelsAi[channel] ? await replied(channel)
				: (await ctx.db.query('channelEvents').withIndex('by_channel_and_eventKey', (q) => q.eq('channel', channel)).first()) !== null;
		}
		const { guest, planning } = aiOverview();
		const row = await getSiteSettingsRow(ctx);
		const spa = await ctx.db.query('services').withIndex('by_status', (q) => q.eq('status', 'active')).first();
		const therapist = await ctx.db.query('staff').withIndex('by_status', (q) => q.eq('status', 'active')).first();
		const product = await ctx.db.query('products').withIndex('by_status_and_sort', (q) => q.eq('status', 'active')).first();
		return {
			spaReady: spa !== null,
			therapistReady: therapist !== null,
			productsReady: product !== null,
			bankAccount: (await readGuestPayments(ctx)).transferAccount !== null,
			paymentMethods: (await readyPayMethods(ctx)).paymentMethods,
			notUsed: row?.setupNotUsed ?? [],
			/** Which finished features are switched on: yes or no, never a variable's value. */
			switchedOn: {
				customerVisit: flags.customerVisit(), healthRecords: flags.healthRecords(), taxDocuments: flags.taxDocuments(), customerErase: flags.customerErase(),
				staffPay: flags.staffPay(), affiliateProgramme: flags.affiliateProgramme(), guestInvites: flags.guestInvites(), partnerPortal: flags.partnerPortal(),
				withholding: flags.affiliateWithholding(), askAi: flags.askAiChat(), myTrip: flags.guestTripView(), receiptQr: flags.guestReceiptLinks(),
			},
			/** Why the AI cannot answer guests, or their planning questions; null when it can. */
			aiProblem: guest.problem ?? planning?.problem ?? null,
			email: set('RESEND_API_KEY') && set('EMAIL_FROM'),
			stripe: set('STRIPE_SECRET_KEY') && set('STRIPE_WEBHOOK_SECRET'),
			messagingImageSecret: set('MESSAGING_IMAGE_SECRET'),
			/** Whether replies written in Meta's apps can be told apart from ours, so that they pause the AI. */
			metaAppId: set('META_APP_ID'),
			villaReady: active.some((p) => realPictures(p.images).length > 0 && p.pricePerNight > 0),
			icalSynced: sources.some((s) => s.lastSyncedAt !== undefined && !s.lastSyncError),
			// Any row may be there already: only the business details count (every business save writes the name).
			profileSaved: row?.businessName !== undefined,
			ownCancellationPolicy: hasOwnCancellationPolicy(mergeSiteSettings(row).cancellationPolicy),
			reviewsLink: Boolean(row?.googleReviews?.readUrl),
			mapsLink: Boolean(row?.mapsUrl),
			channelsReplied,
			channelsAi,
      channelConfig: Object.fromEntries((['line','facebook','instagram','whatsapp'] as const).map(channel => {
        const prefix = channel.toUpperCase();
        const names = channel === 'line' ? ['LINE_CHANNEL_SECRET','LINE_CHANNEL_ACCESS_TOKEN'] : [`${prefix}_APP_SECRET|META_APP_SECRET`,`${prefix}_VERIFY_TOKEN`,`${prefix}_ACCESS_TOKEN`];
        const vars = Object.fromEntries(names.map(name => [name.replace('|',' or '), name.split('|').some(set)]));
        return [channel, { configured: Object.values(vars).every(Boolean), vars }];
      })),
		};
	}
});

import { v } from 'convex/values';
import { GOOGLE_MAPS_HOST } from './googleReviews';
import type { Doc } from '../_generated/dataModel';

export const CHAT_CHANNEL_LABELS = {
	web: 'Website visitors',
	line: 'LINE',
	whatsapp: 'WhatsApp',
	facebook: 'Facebook Messenger',
	instagram: 'Instagram'
} as const;

/** The chat apps a resort connects; the website chat has its own switch. */
export const CHAT_APPS = ['line', 'whatsapp', 'facebook', 'instagram'] as const;
export type ChatApp = (typeof CHAT_APPS)[number];
export const chatAppValidator = v.union(v.literal('line'), v.literal('whatsapp'), v.literal('facebook'), v.literal('instagram'));
/** Whether the AI answers on each; missing means as before: `channelAiOn` in the settings model. */
export const channelAiValidator = v.object({ line: v.optional(v.boolean()), whatsapp: v.optional(v.boolean()), facebook: v.optional(v.boolean()), instagram: v.optional(v.boolean()) });

export const chatReplyLimitsValidator = v.object({
	web: v.optional(v.number()),
	line: v.optional(v.number()),
	whatsapp: v.optional(v.number()),
	facebook: v.optional(v.number()),
	instagram: v.optional(v.number()),
	perChat: v.optional(v.number())
});

export const CHAT_REPLY_LIMIT_DEFAULTS = { web: 500, line: 500, whatsapp: 500, facebook: 500, instagram: 500, perChat: 20 };
export type ChatReplyLimits = typeof CHAT_REPLY_LIMIT_DEFAULTS;
export const CHAT_REPLY_LIMIT_RANGES = {
	web: [1, 10000], line: [1, 10000], whatsapp: [1, 10000], facebook: [1, 10000], instagram: [1, 10000], perChat: [1, 1000]
} as const;

export function resolveChatReplyLimits(row: Pick<Doc<'siteSettings'>, 'chatReplyLimits'> | null): ChatReplyLimits {
	const limits = { ...CHAT_REPLY_LIMIT_DEFAULTS };
	for (const key of Object.keys(limits) as (keyof ChatReplyLimits)[]) {
		limits[key] = row?.chatReplyLimits?.[key] ?? limits[key];
	}
	return limits;
}

// Here and not beside the rules (beds.ts, places.ts): guest pages load the settings, never the rules.
/** What happens when a massage needs more beds than there are. */
export const WHEN_BEDS_FULL = ['warn', 'warn_hide_online', 'never'] as const;
export type WhenBedsFull = (typeof WHEN_BEDS_FULL)[number];
/** Which place for a massage is offered first. */
export const FIRST_PLACES = ['soonest', 'fill_gaps', 'fair_turns'] as const;
export type FirstPlace = (typeof FIRST_PLACES)[number];

export const bookingRulesValidator = v.object({
	unpaidHoldMinutes: v.optional(v.number()),
	chatQuoteValidityMinutes: v.optional(v.number()),
	preArrivalDaysBefore: v.optional(v.number()),
	reviewDaysAfter: v.optional(v.number()),
	minNights: v.optional(v.number()),
	maxAdvanceDays: v.optional(v.number()),
	sameDayCutoff: v.optional(v.string()),
	guestBookingsPerHour: v.optional(v.number()),
	siteBookingsPerHour: v.optional(v.number()),
	beds: v.optional(v.number()),
	whenBedsFull: v.optional(v.union(...WHEN_BEDS_FULL.map(value => v.literal(value)))),
	firstPlace: v.optional(v.union(...FIRST_PLACES.map(value => v.literal(value))))
});

export const BOOKING_RULE_DEFAULTS = {
	unpaidHoldMinutes: 30,
	chatQuoteValidityMinutes: 15,
	preArrivalDaysBefore: 3,
	reviewDaysAfter: 1,
	minNights: 1,
	maxAdvanceDays: 365,
	sameDayCutoff: '',
	/** Guest bookings an hour per phone (and per email for villas), counted separately for villas and services. */
	guestBookingsPerHour: 20,
	/** Guest bookings an hour across the site, counted separately for villas and services. */
	siteBookingsPerHour: 200,
	/** Beds for massages; 0 = nobody set a number, so they are not counted. */
	beds: 0,
	whenBedsFull: 'warn' as WhenBedsFull,
	/** Which free place is offered first. */
	firstPlace: 'soonest' as FirstPlace
};

export type BookingRules = typeof BOOKING_RULE_DEFAULTS;

/** Booking-rate limits and how the spa fills its day stay server-side; the guest site gets every other booking rule. */
export type PublicBookingRules = Omit<BookingRules, 'guestBookingsPerHour' | 'siteBookingsPerHour' | 'beds' | 'whenBedsFull' | 'firstPlace'>;
export function publicBookingRules(rules: BookingRules): PublicBookingRules {
	const { unpaidHoldMinutes, chatQuoteValidityMinutes, preArrivalDaysBefore, reviewDaysAfter, minNights, maxAdvanceDays, sameDayCutoff } = rules;
	return { unpaidHoldMinutes, chatQuoteValidityMinutes, preArrivalDaysBefore, reviewDaysAfter, minNights, maxAdvanceDays, sameDayCutoff };
}

/** Minimum unpaid stay hold (minutes) required before advertising Thai QR (PromptPay) on new stays. */
export const PROMPTPAY_MIN_STAY_HOLD_MINUTES = 60;

export const BOOKING_RULE_RANGES = {
	unpaidHoldMinutes: [10, 1440],
	chatQuoteValidityMinutes: [1, 1440],
	preArrivalDaysBefore: [1, 30],
	reviewDaysAfter: [1, 7],
	minNights: [1, 365],
	maxAdvanceDays: [0, 730],
	guestBookingsPerHour: [1, 200],
	siteBookingsPerHour: [10, 5000],
	beds: [0, 99]
} as const;

/** Rules picked from a list. */
export const BOOKING_RULE_CHOICES = { whenBedsFull: WHEN_BEDS_FULL, firstPlace: FIRST_PLACES } as const;
type BookingRuleChoice = keyof typeof BOOKING_RULE_CHOICES;

/** Rules added after settings history began: an older entry has none of them, and restoring it puts back their default. */
export const LATER_BOOKING_RULES: readonly (keyof BookingRules)[] = ['guestBookingsPerHour', 'siteBookingsPerHour', 'beds', 'whenBedsFull', 'firstPlace'];

export function resolveBookingRules(row: Pick<Doc<'siteSettings'>, 'bookingRules'> | null): BookingRules {
	const rules = { ...BOOKING_RULE_DEFAULTS };
	for (const key of Object.keys(BOOKING_RULE_RANGES) as (keyof typeof BOOKING_RULE_RANGES)[]) {
		rules[key] = row?.bookingRules?.[key] ?? BOOKING_RULE_DEFAULTS[key];
	}
	rules.sameDayCutoff = row?.bookingRules?.sameDayCutoff ?? '';
	rules.whenBedsFull = row?.bookingRules?.whenBedsFull ?? BOOKING_RULE_DEFAULTS.whenBedsFull;
	rules.firstPlace = row?.bookingRules?.firstPlace ?? BOOKING_RULE_DEFAULTS.firstPlace;
	return rules;
}

/**
 * Built-in values used until an admin saves Settings. Business values mirror
 * `src/lib/data/resort-config.ts` (Convex can't import from `src`).
 */
export const SITE_DEFAULTS = {
	businessName: 'Auralis Cove Retreat',
	tagline: 'Where the ocean meets serenity',
	contactEmail: 'rugbykritsakorn@gmail.com',
	contactPhone: '+66 95 682 3432',
	whatsapp: '+66956823432',
	lineId: '@361jhvij',
	lineUrl: 'https://line.me/R/ti/p/@361jhvij',
	address: '88/8 Moo 3, Bophut, Koh Samui, Surat Thani 84320',
	mapsUrl: '',
	currency: 'THB',
	timezone: 'Asia/Bangkok',
	checkInTime: '14:00',
	checkOutTime: '11:00',
	cancellationPolicy: 'Free cancellation up to 48 hours before check-in.',
	ai: { tone: 'warm, concise, and helpful', extraInstructions: '', maxWords: 150, fastReplies: false },
	// No default footer: the retired brand line (RETIRED_EMAIL_FOOTER) must not reach guest emails.
	email: { fromName: '', ownerNotificationEmail: '', footer: '' }
};

/** The old default email footer, from a retired brand. */
export const RETIRED_EMAIL_FOOTER = 'Spin & Stay — Spin around every room. Then book your stay.';

export const BUSINESS_FIELDS = [
	'businessName',
	'tagline',
	'contactEmail',
	'contactPhone',
	'whatsapp',
	'lineId',
	'lineUrl',
	'address',
	'mapsUrl',
	'currency',
	'timezone',
	'checkInTime',
	'checkOutTime',
	'cancellationPolicy'
] as const;

export type BusinessField = (typeof BUSINESS_FIELDS)[number];

export type BusinessSettings = Record<BusinessField, string>;

/** `fastReplies` opts this account into OpenAI Fast mode: quicker replies at twice the per-token price. */
export type AiSettings = { tone: string; extraInstructions: string; maxWords: number; fastReplies: boolean };

export type EmailSettings = { fromName: string; ownerNotificationEmail: string; footer: string };

/**
 * Guest-facing switches, all off until the owner turns them on (W11):
 * - `siteMode`: 'demo' keeps today's demonstration-resort disclosure on the Terms and in the
 *   concierge; 'live' (the owner's launch decision) uses production copy and presents Settings
 *   facts as policy.
 * - `allInRates`: the owner confirms that villa nightly rates include VAT and service charge; only
 *   then do guests read the all-in claim.
 */
export const siteModeValidator = v.union(v.literal('demo'), v.literal('live'));
export type SiteMode = 'demo' | 'live';
export type GuestSwitches = { siteMode: SiteMode; allInRates: boolean };
export const GUEST_SWITCH_DEFAULTS: GuestSwitches = { siteMode: 'demo', allInRates: false };

/**
 * Guest information switches (W10a), all off until the owner turns them on:
 * - `guestFaq`: publishes the localized `/faq` page (404 + noindex while off) and allows FAQ links/sitemap inclusion.
 * - `guestPolicyPanels`: displays the "Good to know" policy panel on guest surfaces.
 */
export type GuestInfoSwitches = { guestFaq: boolean; guestPolicyPanels: boolean };
export const GUEST_INFO_SWITCH_DEFAULTS: GuestInfoSwitches = { guestFaq: false, guestPolicyPanels: false };

/** Live mode holds guests to the cancellation policy, so it must be the owner's own: not blank, not the demo text. */
export function hasOwnCancellationPolicy(policy: string): boolean {
	const text = policy.trim();
	return text !== '' && text !== SITE_DEFAULTS.cancellationPolicy;
}

export const LIVE_POLICY_ERROR = 'A live website needs your own cancellation policy, not a blank one or the demo text. Save one under Business, or set the website to Demo first.';

export type EffectiveSettings = BusinessSettings & GuestSwitches & GuestInfoSwitches & {
	/** Bumped only when a guest policy fact changes (shared/guestPolicy `policyChanged`); 0 until then. */
	policyRevision: number;
	bookingRules: BookingRules;
	chatReplyLimits: ChatReplyLimits;
	ai: AiSettings;
	email: EmailSettings;
	demoDefaultFields?: BusinessField[];
	updatedAt: number | null;
	updatedByEmail: string | null;
};

/** Saved values merged over the defaults. Blank email fields mean "use the fallback" (business name, env). */
export function mergeSiteSettings(row: Doc<'siteSettings'> | null): EffectiveSettings {
	const business = {} as BusinessSettings;
	for (const field of BUSINESS_FIELDS) business[field] = row?.[field] ?? SITE_DEFAULTS[field];
	return {
		...business,
		bookingRules: resolveBookingRules(row),
		chatReplyLimits: resolveChatReplyLimits(row),
		// The map link has no demo value: unset, it is simply empty.
		demoDefaultFields: BUSINESS_FIELDS.filter(field => field !== 'mapsUrl' && row?.[field] === undefined),
		siteMode: row?.siteMode ?? GUEST_SWITCH_DEFAULTS.siteMode,
		allInRates: row?.allInRates ?? GUEST_SWITCH_DEFAULTS.allInRates,
		guestFaq: row?.guestFaq === true,
		guestPolicyPanels: row?.guestPolicyPanels === true,
		policyRevision: row?.policyRevision ?? 0,
		ai: {
			tone: row?.ai?.tone || SITE_DEFAULTS.ai.tone,
			extraInstructions: row?.ai?.extraInstructions ?? SITE_DEFAULTS.ai.extraInstructions,
			maxWords: row?.ai?.maxWords ?? SITE_DEFAULTS.ai.maxWords,
			fastReplies: row?.ai?.fastReplies ?? SITE_DEFAULTS.ai.fastReplies
		},
		email: {
			fromName: row?.email?.fromName ?? SITE_DEFAULTS.email.fromName,
			ownerNotificationEmail: row?.email?.ownerNotificationEmail ?? SITE_DEFAULTS.email.ownerNotificationEmail,
			// A footer saved while the retired default prefilled the form reads as blank.
			footer: row?.email?.footer === RETIRED_EMAIL_FOOTER ? '' : (row?.email?.footer ?? SITE_DEFAULTS.email.footer)
		},
		updatedAt: row?.updatedAt ?? null,
		updatedByEmail: row?.updatedByEmail ?? null
	};
}

// Validation is shared with the admin form so errors show inline before saving.

const EMAIL = /^[^\s@<>]+@[^\s@<>]+\.[^\s@<>]+$/;

const TIME = /^([01]\d|2[0-3]):[0-5]\d$/;

type Rule = { label: string; max: number; required?: boolean; check?: (value: string) => string | null };

const email = (value: string) => (EMAIL.test(value) ? null : 'Enter a valid email address.');

const time = (value: string) => (TIME.test(value) ? null : 'Use 24-hour HH:mm, e.g. 14:00.');

function timezone(value: string) {
	try {
		new Intl.DateTimeFormat('en-US', { timeZone: value });
		return null;
	} catch {
		return 'Use an IANA time zone, e.g. Asia/Bangkok.';
	}
}

/**
 * A link to one place on Google Maps: its Share link, or an address from google.…/maps. A search is
 * refused, because Google answers it with every hotel near the words.
 */
function googleMapsLink(value: string) {
	const url = URL.parse(value);
	const place = url && url.protocol === 'https:' && !url.username && !url.password && !url.port && (
		(url.hostname === 'maps.app.goo.gl' && url.pathname.length > 1)
		|| (url.hostname === 'goo.gl' && /^\/maps\/./.test(url.pathname))
		|| (GOOGLE_MAPS_HOST.test(url.hostname) && !url.pathname.startsWith('/maps/search')
			&& (/^\/maps(\/|$)/.test(url.pathname) || (url.hostname.startsWith('maps.') && url.search !== '')))
	);
	return place ? null : 'Use your place’s Google Maps link: in Google Maps, Share › Copy link (maps.app.goo.gl/…).';
}

const BUSINESS_RULES: Record<BusinessField, Rule> = {
	businessName: { label: 'Business name', max: 100, required: true },
	tagline: { label: 'Tagline', max: 200 },
	contactEmail: { label: 'Contact email', max: 200, check: email },
	contactPhone: { label: 'Contact phone', max: 40 },
	whatsapp: { label: 'WhatsApp', max: 40 },
	lineId: { label: 'LINE ID', max: 60 },
	lineUrl: {
		label: 'LINE URL',
		max: 300,
		check: (value) => (/^https:\/\/\S+$/.test(value) ? null : 'Use a full https:// link.')
	},
	address: { label: 'Address', max: 300 },
	mapsUrl: { label: 'Google Maps link', max: 500, check: googleMapsLink },
	currency: {
		label: 'Currency',
		max: 10,
		required: true,
		check: (value) => (/^[A-Z]{3}$/.test(value) ? null : 'Use a 3-letter code, e.g. THB.')
	},
	timezone: { label: 'Time zone', max: 60, required: true, check: timezone },
	checkInTime: { label: 'Check-in time', max: 5, required: true, check: time },
	checkOutTime: { label: 'Check-out time', max: 5, required: true, check: time },
	cancellationPolicy: { label: 'Cancellation policy', max: 1000 }
};

const AI_RULES: Record<'tone' | 'extraInstructions', Rule> = {
	tone: { label: 'Tone', max: 200 },
	extraInstructions: { label: 'Extra instructions', max: 2000 }
};

const EMAIL_RULES: Record<keyof EmailSettings, Rule> = {
	fromName: {
		label: 'Sender name',
		max: 100,
		check: (value) => (/[<>"\r\n]/.test(value) ? 'Remove < > " and line breaks.' : null)
	},
	ownerNotificationEmail: { label: 'Owner notification email', max: 200, check: email },
	footer: { label: 'Footer', max: 500 }
};

export const MAX_WORDS_RANGE = { min: 30, max: 400 };

export type SettingsErrors = Record<string, string>;

function cleanText<K extends string>(
	input: Partial<Record<K, string>>,
	rules: Record<K, Rule>,
	prefix: string,
	errors: SettingsErrors
) {
	const values: Partial<Record<K, string>> = {};
	for (const key of Object.keys(input) as K[]) {
		const raw = input[key];
		if (raw === undefined) continue;
		const rule = rules[key];
		if (!rule) continue;
		const value = key === 'currency' ? raw.trim().toUpperCase() : raw.trim();
		const error =
			!value && rule.required
				? `${rule.label} is required.`
				: value.length > rule.max
					? `${rule.label} must be ${rule.max} characters or fewer.`
					: value && rule.check
						? rule.check(value)
						: null;
		if (error) errors[`${prefix}${key}`] = error;
		values[key] = value;
	}
	return values;
}

export type SettingsInput = {
	business?: Partial<BusinessSettings>;
	bookingRules?: Partial<BookingRules>;
	chatReplyLimits?: Partial<ChatReplyLimits>;
	ai?: Partial<AiSettings>;
	email?: Partial<EmailSettings>;
};

/** Trims and checks every provided field. Nested settings use dotted error keys. */
export function validateSettingsInput(input: SettingsInput) {
	const errors: SettingsErrors = {};
	const business = input.business ? cleanText(input.business, BUSINESS_RULES, '', errors) : undefined;
	let ai: Partial<AiSettings> | undefined;
	if (input.ai) {
		const { maxWords, fastReplies, ...text } = input.ai;
		ai = cleanText(text, AI_RULES, 'ai.', errors);
		if (fastReplies !== undefined) {
			if (typeof fastReplies !== 'boolean') errors['ai.fastReplies'] = 'Fast replies must be on or off.';
			ai.fastReplies = fastReplies;
		}
		if (maxWords !== undefined) {
			if (!Number.isInteger(maxWords) || maxWords < MAX_WORDS_RANGE.min || maxWords > MAX_WORDS_RANGE.max) {
				errors['ai.maxWords'] =
					`Max words must be a whole number from ${MAX_WORDS_RANGE.min} to ${MAX_WORDS_RANGE.max}.`;
			}
			ai.maxWords = maxWords;
		}
	}
	const emailValues = input.email ? cleanText(input.email, EMAIL_RULES, 'email.', errors) : undefined;
	const bookingRules = input.bookingRules ? { ...input.bookingRules } : undefined;
	if (bookingRules) {
		for (const key of Object.keys(BOOKING_RULE_RANGES) as (keyof typeof BOOKING_RULE_RANGES)[]) {
			const value = bookingRules[key];
			const [min, max] = BOOKING_RULE_RANGES[key];
			if (value !== undefined && (!Number.isInteger(value) || value < min || value > max))
				errors[`bookingRules.${key}`] = `${key} must be a whole number from ${min} to ${max}.`;
		}
		for (const key of Object.keys(BOOKING_RULE_CHOICES) as BookingRuleChoice[]) {
			const value: string | undefined = bookingRules[key];
			if (value !== undefined && !(BOOKING_RULE_CHOICES[key] as readonly string[]).includes(value)) errors[`bookingRules.${key}`] = 'Choose one of the options.';
		}
		if (bookingRules.sameDayCutoff !== undefined) {
			bookingRules.sameDayCutoff = bookingRules.sameDayCutoff.trim();
			if (bookingRules.sameDayCutoff && !TIME.test(bookingRules.sameDayCutoff))
				errors['bookingRules.sameDayCutoff'] = 'Use 24-hour HH:mm, e.g. 14:00.';
		}
	}
	const chatReplyLimits = input.chatReplyLimits ? { ...input.chatReplyLimits } : undefined;
	if (chatReplyLimits) {
		for (const key of Object.keys(CHAT_REPLY_LIMIT_RANGES) as (keyof ChatReplyLimits)[]) {
			const value = chatReplyLimits[key];
			const [min, max] = CHAT_REPLY_LIMIT_RANGES[key];
			if (value !== undefined && (!Number.isInteger(value) || value < min || value > max)) {
				const label = key === 'perChat' ? 'AI replies per chat per hour' : `${CHAT_CHANNEL_LABELS[key]} AI replies per hour`;
				errors[`chatReplyLimits.${key}`] = `${label} must be a whole number from ${min} to ${max}.`;
			}
		}
	}
	return { business, ai, email: emailValues, bookingRules, chatReplyLimits, errors };
}

export function checkoutExpiresAt(booking: Doc<'bookings'>): number {
  return Math.max(booking.stripeCheckoutExpiresAt ?? 0, booking.checkoutRequest?.expiresAt ?? 0);
}

/** A reserved Stripe request also protects dates if its HTTP response was lost. */
export function bookingHoldExpiresAt(booking: Doc<'bookings'>): number {
	return Math.max(
		booking.unpaidHoldExpiresAt ?? booking.createdAt + 24 * 60 * 60_000,
		checkoutExpiresAt(booking)
	);
}

/** Until when an unpaid online booking keeps its nights for the guest. Null when nothing frees them by itself. */
export function unpaidHoldUntil(booking: Doc<'bookings'>): number | null {
	return booking.status === 'pending' && booking.paymentStatus !== 'paid' && (booking.source !== 'admin' || booking.rangeOffer) && !booking.activeTransferCheckId
		? bookingHoldExpiresAt(booking) : null;
}

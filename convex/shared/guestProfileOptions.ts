import { v, type Infer } from 'convex/values';

/**
 * Guest self-service rules shared by the server and the guest/staff screens. Pure.
 * - Stay preferences: what a signed-in guest tells the resort to prepare their villa. The guest can
 *   see and edit them; staff see them on the profile. They are not staff notes.
 * - Wording versions: the guest's explicit agreement to create an account record, and the deletion
 *   request they confirm. The screens show localized words; the server records the version shown.
 */

export const PILLOW_OPTIONS = ['soft', 'firm', 'hypoallergenic'] as const;
export type PillowOption = (typeof PILLOW_OPTIONS)[number];
export const pillowOption = v.union(v.literal('soft'), v.literal('firm'), v.literal('hypoallergenic'));

/** Languages the resort writes guest messages in: the site's locales. */
export const MESSAGE_LANGUAGES = ['en', 'th', 'zh-CN', 'ja', 'ko', 'ru', 'de', 'fr', 'es', 'it', 'hi'] as const;
export type MessageLanguage = (typeof MESSAGE_LANGUAGES)[number];
export const messageLanguage = v.union(
	v.literal('en'), v.literal('th'), v.literal('zh-CN'), v.literal('ja'), v.literal('ko'), v.literal('ru'),
	v.literal('de'), v.literal('fr'), v.literal('es'), v.literal('it'), v.literal('hi'),
);
/** Each language in its own name, for staff and for the guest's picker. */
export const MESSAGE_LANGUAGE_NAMES: Record<MessageLanguage, string> = {
	en: 'English', th: 'ไทย', 'zh-CN': '中文', ja: '日本語', ko: '한국어', ru: 'Русский', de: 'Deutsch', fr: 'Français', es: 'Español', it: 'Italiano', hi: 'हिन्दी',
};
export const PILLOW_LABELS: Record<PillowOption, string> = { soft: 'Soft', firm: 'Firm', hypoallergenic: 'Hypoallergenic' };

export const DIETARY_MAX = 120;
export const OCCASION_MAX = 80;

export const stayPreferencesInput = {
	dietary: v.union(v.string(), v.null()),
	pillow: v.union(pillowOption, v.null()),
	occasion: v.union(v.string(), v.null()),
	messageLanguage: v.union(messageLanguage, v.null()),
};
export const stayPreferencesView = v.object({ ...stayPreferencesInput, revision: v.number(), updatedAt: v.union(v.number(), v.null()) });
export type StayPreferences = Infer<typeof stayPreferencesView>;

export const EMPTY_PREFERENCES: StayPreferences = { dietary: null, pillow: null, occasion: null, messageLanguage: null, revision: 0, updatedAt: null };

export type PreferenceTextError = 'too_long' | 'invalid';

/** Trimmed single-line text, null when empty; an error for control characters or a value over `max`. */
export function preferenceText(value: string | null, max: number): { value: string | null } | { error: PreferenceTextError } {
	if (value === null) return { value: null };
	// Control characters never belong in a note shown to staff.
	if (/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/.test(value)) return { error: 'invalid' };
	const text = value.trim().replace(/\s+/g, ' ');
	if (!text) return { value: null };
	if (text.length > max) return { error: 'too_long' };
	return { value: text };
}

/** Whether a guest has said anything at all. */
export function hasPreferences(preferences: Pick<StayPreferences, 'dietary' | 'pillow' | 'occasion' | 'messageLanguage'>) {
	return preferences.dietary !== null || preferences.pillow !== null || preferences.occasion !== null || preferences.messageLanguage !== null;
}

/**
 * The guest agrees that the resort creates a guest record from their verified sign-in, to hold
 * their bookings, preferences and message choices. A new version gets a new constant.
 */
export const ENROLLMENT_WORDING_VERSION = 'guest-enrollment-v1';
/** The guest confirms they ask the resort to delete their account data (records the law requires are kept). */
export const DELETION_WORDING_VERSION = 'guest-deletion-v1';
/** The resort replies to a deletion request within this many days (the staff follow-up is due then). */
export const DELETION_RESPONSE_DAYS = 30;
export const DELETION_TASK_TITLE = 'Data deletion request from guest account';

/** The account export's format; bump when its shape changes. */
export const GUEST_EXPORT_FORMAT = 'guest-account-export-v1' as const;
export const GUEST_EXPORT_PARTS = ['stays', 'services', 'points', 'consents'] as const;
export type GuestExportPart = (typeof GUEST_EXPORT_PARTS)[number];
export const guestExportPart = v.union(v.literal('stays'), v.literal('services'), v.literal('points'), v.literal('consents'));
/** Rows per export page. */
export const GUEST_EXPORT_PAGE = 100;

/** Kinds of record of the customer visit page, as the download lists them (visits/private/held). */
export const HELD_CATEGORIES = [
	'visits', 'forms', 'bodyMaps', 'notes', 'files', 'consents', 'results', 'reviews', 'goals', 'links', 'openings', 'companies', 'taxPapers',
] as const;
export type HeldCategory = (typeof HELD_CATEGORIES)[number];
export const heldCategory = v.union(...HELD_CATEGORIES.map(category => v.literal(category)));
/** Counted up to this many of a kind; more is said as "200+". */
export const HELD_LIMIT = 200;

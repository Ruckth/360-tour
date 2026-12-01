import { v, type Infer } from 'convex/values';

/**
 * Our own Google review settings (W9). Nothing here comes from Google: the place ID and the two
 * links are what the owner copies from their Business Profile. `showLink` is the
 * `googleReviewLink` switch; it is off until the owner turns it on.
 */
export const googleReviewSettings = v.object({
	placeId: v.string(),
	/** "Read our reviews on Google". */
	readUrl: v.string(),
	/** "Review us on Google": Business Profile › Read reviews › Get more reviews. */
	writeUrl: v.string(),
	showLink: v.boolean()
});
export type GoogleReviewSettings = Infer<typeof googleReviewSettings>;

export const GOOGLE_REVIEW_DEFAULTS: GoogleReviewSettings = { placeId: '', readUrl: '', writeUrl: '', showLink: false };

/** What a guest page may see: the links only, and only while the switch is on. */
export type GoogleReviewLinks = { readUrl: string | null; writeUrl: string | null } | null;

const MAX_URL = 500;

/** google.com, google.co.th, maps.google.com and Google's own short-link hosts. */
function isGoogleHost(host: string) {
	return ['g.page', 'g.co', 'goo.gl', 'maps.app.goo.gl'].includes(host)
		|| /^([a-z0-9-]+\.)*google\.(com|[a-z]{2}|co\.[a-z]{2}|com\.[a-z]{2})$/.test(host);
}

/** An https link on a Google host, normalized; null for anything else. */
export function googleUrl(value: string): string | null {
	const text = value.trim();
	if (!text || text.length > MAX_URL) return null;
	let url: URL;
	try {
		url = new URL(text);
	} catch {
		return null;
	}
	if (url.protocol !== 'https:' || url.username || url.password || url.port || !isGoogleHost(url.hostname)) return null;
	return url.toString();
}

/** Validates the owner's input; returns the values to store or the first error. */
export function cleanGoogleReviewSettings(input: GoogleReviewSettings): { value: GoogleReviewSettings; error: null } | { value: null; error: string } {
	const placeId = input.placeId.trim();
	if (placeId && !/^[A-Za-z0-9_-]{10,300}$/.test(placeId)) return { value: null, error: 'Enter the place ID exactly as Google shows it, for example ChIJ…' };
	const links: Record<'readUrl' | 'writeUrl', string> = { readUrl: '', writeUrl: '' };
	for (const field of ['readUrl', 'writeUrl'] as const) {
		if (!input[field].trim()) continue;
		const url = googleUrl(input[field]);
		if (!url) return { value: null, error: `${field === 'readUrl' ? 'Read reviews' : 'Write a review'} link must be an https link on a Google address (google.com, g.page or maps.app.goo.gl).` };
		links[field] = url;
	}
	if (input.showLink && !links.readUrl && !links.writeUrl) return { value: null, error: 'Add a Google review link before showing it to guests.' };
	return { value: { placeId, ...links, showLink: input.showLink }, error: null };
}

/** The public projection: null while the switch is off or no valid link is saved. */
export function googleReviewLinks(saved: GoogleReviewSettings | undefined): GoogleReviewLinks {
	if (!saved?.showLink) return null;
	const readUrl = googleUrl(saved.readUrl);
	const writeUrl = googleUrl(saved.writeUrl);
	return readUrl || writeUrl ? { readUrl, writeUrl } : null;
}

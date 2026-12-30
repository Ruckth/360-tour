import { v, type Infer } from 'convex/values';

/**
 * Our own Google review settings (W9). Nothing here comes from Google: the place ID and the two
 * links are what the owner copies from their Business Profile. `showLink` is the
 * `googleReviewLink` switch; it is off until the owner turns it on.
 */
export const googleReviewSettings = v.object({
	placeId: v.string(),
	/** "Read our reviews on Google": the Maps listing. */
	readUrl: v.string(),
	/** "Review us on Google": Business Profile › Read reviews › Get more reviews. */
	writeUrl: v.string(),
	showLink: v.boolean()
});
export type GoogleReviewSettings = Infer<typeof googleReviewSettings>;

export const GOOGLE_REVIEW_DEFAULTS: GoogleReviewSettings = { placeId: '', readUrl: '', writeUrl: '', showLink: false };

/** What a guest page may see: the links only, and only while the switch is on with a read link. */
export type GoogleReviewLinks = { readUrl: string; writeUrl: string | null } | null;

export type GoogleReviewLinkKind = 'readUrl' | 'writeUrl';

const MAX_URL = 500;
const CODE = '[A-Za-z0-9_-]+';
/** google.com or a country Google domain, bare or with `www.`/`maps.`. */
export const GOOGLE_MAPS_HOST = /^(www\.|maps\.)?google\.(com|[a-z]{2}|co\.[a-z]{2}|com\.[a-z]{2})$/;

/**
 * The listing and review-form links Google gives an owner, and nothing else on Google:
 * - read: a Maps share link (`maps.app.goo.gl/…`), a Business Profile link (`g.page/r/…`),
 *   a Maps place page (`google.…/maps/place/…`) or a Maps customer ID link (`?cid=…`);
 * - write: the Business Profile review link (`g.page/r/…/review`).
 */
function linkKind(url: URL): GoogleReviewLinkKind | null {
	const { hostname: host, pathname: path } = url;
	if (host === 'maps.app.goo.gl') return new RegExp(`^/${CODE}/?$`).test(path) ? 'readUrl' : null;
	if (host === 'g.page') {
		if (new RegExp(`^/r/${CODE}/?$`).test(path)) return 'readUrl';
		if (new RegExp(`^/r/${CODE}/review/?$`).test(path)) return 'writeUrl';
		return null;
	}
	if (!GOOGLE_MAPS_HOST.test(host)) return null;
	if (/^\/maps\/place\/[^/]+/.test(path)) return 'readUrl';
	const cid = url.searchParams.get('cid');
	if ((path === '/' || path === '/maps' || path === '/maps/') && cid && /^\d{5,25}$/.test(cid)) return 'readUrl';
	return null;
}

function decoded(text: string) {
	let current = text;
	for (let round = 0; round < 3; round++) {
		try {
			const next = decodeURIComponent(current);
			if (next === current) break;
			current = next;
		} catch {
			break;
		}
	}
	return current;
}

/**
 * Whether a link would publish a place ID: Google's place-ID parameters, a Maps `!19s` place-ID
 * segment, anything shaped like a `ChIJ…` place ID, or the saved place ID itself (raw or encoded).
 */
function carriesPlaceId(url: string, placeId: string) {
	const text = decoded(url);
	if (/place_?id/i.test(text) || text.includes('!19s') || /ChIJ[A-Za-z0-9_-]{12,}/.test(text)) return true;
	return placeId !== '' && (text.includes(placeId) || url.includes(placeId) || url.includes(encodeURIComponent(placeId)));
}

/** An https link of the given kind, normalized; null for anything else. */
function linkOfKind(value: string, kind: GoogleReviewLinkKind): string | null {
	const text = value.trim();
	if (!text || text.length > MAX_URL) return null;
	let url: URL;
	try {
		url = new URL(text);
	} catch {
		return null;
	}
	if (url.protocol !== 'https:' || url.username || url.password || url.port || linkKind(url) !== kind) return null;
	return url.toString();
}

/**
 * An https Google listing (`readUrl`) or review-form (`writeUrl`) link, normalized, that carries
 * no place ID; null for anything else, including the other kind of link.
 */
export function googleReviewUrl(value: string, kind: GoogleReviewLinkKind, placeId = ''): string | null {
	const url = linkOfKind(value, kind);
	return url && !carriesPlaceId(url, placeId.trim()) ? url : null;
}

const LINK_ERRORS: Record<GoogleReviewLinkKind, string> = {
	readUrl: 'Read reviews link must be your Google Maps listing: the Share link from Google Maps (maps.app.goo.gl/…) or your Business Profile link (g.page/r/…).',
	writeUrl: 'Write a review link must be the link from Business Profile › Read reviews › Get more reviews (g.page/r/…/review).'
};
const PLACE_ID_IN_LINK = 'This link contains a place ID, which guests must not see. Use the Share link from Google Maps or your Business Profile instead.';

/** Validates the owner's input; returns the values to store or the first error. */
export function cleanGoogleReviewSettings(input: GoogleReviewSettings): { value: GoogleReviewSettings; error: null } | { value: null; error: string } {
	const placeId = input.placeId.trim();
	if (placeId && !/^[A-Za-z0-9_-]{10,300}$/.test(placeId)) return { value: null, error: 'Enter the place ID exactly as Google shows it, for example ChIJ…' };
	const links: Record<GoogleReviewLinkKind, string> = { readUrl: '', writeUrl: '' };
	for (const field of ['readUrl', 'writeUrl'] as const) {
		if (!input[field].trim()) continue;
		const url = linkOfKind(input[field], field);
		if (!url) return { value: null, error: LINK_ERRORS[field] };
		if (carriesPlaceId(url, placeId)) return { value: null, error: PLACE_ID_IN_LINK };
		links[field] = url;
	}
	if (input.showLink && !links.readUrl) return { value: null, error: 'Add the read reviews link before showing it to guests.' };
	return { value: { placeId, ...links, showLink: input.showLink }, error: null };
}

/** The public projection: null while the switch is off or no valid read link is saved. Never the place ID. */
export function googleReviewLinks(saved: GoogleReviewSettings | undefined): GoogleReviewLinks {
	if (!saved?.showLink) return null;
	const readUrl = googleReviewUrl(saved.readUrl, 'readUrl', saved.placeId);
	if (!readUrl) return null;
	return { readUrl, writeUrl: googleReviewUrl(saved.writeUrl, 'writeUrl', saved.placeId) };
}

/**
 * The review-form link staff send a guest ("Copy review link", chat Insert): the saved write link,
 * validated, whether or not the guest pages show the read link. Null when none is saved.
 */
export function googleReviewWriteLink(saved: GoogleReviewSettings | undefined): string | null {
	return saved?.writeUrl ? googleReviewUrl(saved.writeUrl, 'writeUrl', saved.placeId) : null;
}

/**
 * Guest secret-link pages (shop plan W13a-1, contract C). A link that opens one guest's booking, bill,
 * trip, receipt, gift or villa order carries its secret in the URL: in the query for the old booking pay
 * and success links, and as the path segment after the prefix for the new pages. Pure: the browser, the
 * Start server and Convex share this one classification.
 *
 * Matching is deliberately wide, because the router ignores case: any letter case, percent-encoding
 * (each valid escape decoded, a malformed one kept as it is), doubled or trailing slashes, and a
 * locale-shaped first segment (a real locale, or a mistyped one that ends in a 404) still count as a
 * secret page. The old pay and success paths take any first segment, as their optional locale
 * parameter does in the router.
 */

/** Old links: the booking access token (or a chat proposal) is in the query. */
export const QUERY_SECRET_PATHS = ['/booking/pay', '/booking/success'] as const;

/**
 * New links: the next path segment is the secret. Bill pay, trip, receipt, health results, gift, villa ordering, the
 * printed villa menu and a partner's invite link; their routes land with the cards that own them.
 */
export const SECRET_PATH_PREFIXES = ['/pay', '/trip', '/receipt', '/results', '/gift', '/villa', '/menu', '/partners/join'] as const;

/** Query keys that carry a secret on any URL (the old links, and the display pairing secret). */
export const SECRET_QUERY_KEYS = ['token', 'bookingtoken', 'booking_token', 'accesstoken', 'access_token', 'proposal', 'pair'] as const;

const LOCALE_SHAPED = /^[a-z]{2}(?:-[a-z]{2,4})?$/;

/**
 * Each run of valid percent-escapes decoded on its own; a malformed one stays as it is. So one bad
 * escape never hides the rest of a path (`/%74rip/abc%` is still `/trip/abc%`).
 */
export function decodeEscapes(value: string): string {
	return value.replace(/(?:%[0-9a-f]{2})+/gi, (run) => {
		try {
			return decodeURIComponent(run);
		} catch {
			return run;
		}
	});
}

function normalize(pathname: string) {
	const path = decodeEscapes(pathname.split(/[?#]/, 1)[0])
		.toLowerCase().replace(/\\/g, '/').replace(/\/{2,}/g, '/').replace(/\/+$/, '');
	return path.startsWith('/') ? path : `/${path}`;
}

const isQuerySecretPath = (path: string) => (QUERY_SECRET_PATHS as readonly string[]).includes(path);

function prefixTemplate(path: string): string | null {
	const prefix = SECRET_PATH_PREFIXES.find((candidate) => path.startsWith(`${candidate}/`));
	return prefix && path.slice(prefix.length + 1).split('/', 1)[0] ? `${prefix}/$token` : null;
}

/** The route template of a secret-link page (`/trip/$token`, `/booking/pay`), or null for any other path. */
export function secretRouteTemplate(pathname: string): string | null {
	const path = normalize(pathname);
	if (isQuerySecretPath(path)) return path;
	const direct = prefixTemplate(path);
	if (direct) return direct;
	const [, first] = path.split('/');
	if (!first) return null;
	const rest = path.slice(first.length + 1);
	if (isQuerySecretPath(rest)) return rest;
	return LOCALE_SHAPED.test(first) ? prefixTemplate(rest) : null;
}

export function isSecretPath(pathname: string): boolean {
	return secretRouteTemplate(pathname) !== null;
}

/** A path (with any query and hash) safe to record: a secret page becomes its template, with no query. */
export function redactSecretPath(path: string): string {
	return secretRouteTemplate(path) ?? path;
}

/**
 * The page a guest was on, for records staff can read or search: the pathname only (no query or hash,
 * which carry dates, codes and the old links' tokens), a secret page as its template. Undefined for
 * anything that is not a same-site path.
 */
export function recordedPagePath(value: string | undefined, max = 200): string | undefined {
	if (!value) return undefined;
	const path = value.trim().split(/[?#]/, 1)[0].replace(/[\s\u0000-\u001f\u007f]/g, '');
	if (!path.startsWith('/') || path.startsWith('//') || path.startsWith('/\\')) return undefined;
	return redactSecretPath(path).slice(0, max) || undefined;
}

/** Where a guest came from, for records: the other site's origin only. */
export function recordedReferrer(value: string | undefined): string | undefined {
	if (!value) return undefined;
	try {
		const url = new URL(value.trim());
		return url.protocol === 'http:' || url.protocol === 'https:' ? url.origin : undefined;
	} catch {
		return undefined;
	}
}

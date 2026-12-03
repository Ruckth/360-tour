export const PRODUCTION_MEDIA_HOST = 'media.helpgueststay.com';
export const STAGING_MEDIA_HOST = 'pub-faeea5112d2449d39cd91d93aa4c0603.r2.dev';

export function propertyMediaHost(publicBaseUrl: string | undefined) {
	return publicBaseUrl === 'https://' + STAGING_MEDIA_HOST ? STAGING_MEDIA_HOST : PRODUCTION_MEDIA_HOST;
}
export const IMAGE_HOSTS = ['images.unsplash.com', 'qr-official.line.me'] as const;
export const IMAGE_HOST_SUFFIX = '.convex.cloud';

export function allowedImageUrl(value: string, mediaHost?: string): boolean {
  // WHATWG URL parsing treats backslashes as slashes; /\host can become a new origin.
  if (value.includes('\\') || /[\u0000-\u001f]/.test(value)) return false;
	if (/^\/(?!\/)\S+$/.test(value)) return true;
	if (!value.startsWith('https://') || /\s/.test(value)) return false;
	try {
		const url = new URL(value);
		const convexSubdomain = url.hostname.endsWith(IMAGE_HOST_SUFFIX)
			? url.hostname.slice(0, -IMAGE_HOST_SUFFIX.length)
			: '';
		return url.protocol === 'https:' && !url.username && !url.password && !url.port &&
			(IMAGE_HOSTS.some((host) => url.hostname === host) ||
				(mediaHost !== undefined && url.hostname === PRODUCTION_MEDIA_HOST) ||
				(mediaHost === STAGING_MEDIA_HOST && url.hostname === STAGING_MEDIA_HOST) ||
				(convexSubdomain.length > 0 && !convexSubdomain.includes('.')));
	} catch {
		return false;
	}
}

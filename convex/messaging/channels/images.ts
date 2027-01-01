import type { ReplyCard } from '../../shared/replyCards';
import { propertyMediaHost } from '../../shared/imageUrls';
import { allowedMessagingImageSource } from '../../shared/messagingImages';
import { readEnv } from '../../lib/env';

/** The picture's full address when a card in a chat may show it; null when pictures aren't set up, or it isn't one of ours. */
export function usableMessagingImage(source: string, siteUrl: string): string | null {
  const url = source.startsWith('/') && !source.startsWith('//') ? new URL(source, siteUrl).href : source;
  return readEnv('MESSAGING_IMAGE_SECRET') && allowedMessagingImageSource(url, siteUrl, propertyMediaHost(readEnv('R2_PUBLIC_BASE_URL'))) ? url : null;
}

/** The dedicated media capability authorizes JPEG conversion; it never authenticates a webhook API. */
export async function signedMessagingImage(source: string, siteUrl: string): Promise<string | null> {
  const secret = readEnv('MESSAGING_IMAGE_SECRET'), picture = usableMessagingImage(source, siteUrl);
  if (!secret || !picture) return null;
  const key = await crypto.subtle.importKey('raw', new TextEncoder().encode(secret), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  const bytes = await crypto.subtle.sign('HMAC', key, new TextEncoder().encode(`messaging-image:v1:${picture}`));
  const url = new URL('/api/messaging/image', siteUrl);
  url.searchParams.set('src', picture); url.searchParams.set('sig', Array.from(new Uint8Array(bytes), b => b.toString(16).padStart(2, '0')).join(''));
  return url.protocol === 'https:' && url.href.length <= 2000 ? url.href : null;
}

export async function withMessagingImages(card: ReplyCard | undefined, siteUrl: string): Promise<ReplyCard | undefined> {
  if (!card) return;
  return { ...card, items: await Promise.all(card.items.map(async item => {
    const { imageUrl: source, ...rest } = item, imageUrl = source && await signedMessagingImage(source, siteUrl);
    return imageUrl ? { ...rest, imageUrl } : rest;
  })) };
}

import { createHmac, timingSafeEqual } from 'node:crypto';
import { platformMediaHost } from '@/platform/image-config';
import { allowedMessagingImageSource } from 'convex/shared/messagingImages';

function signature(source: string, secret: string): string {
  return createHmac('sha256', secret).update(`messaging-image:v1:${source}`).digest('hex');
}

/** Only a picture the server signed is converted; this is not an open image proxy. */
export function authorizedMessagingImage(source: string, supplied: string, siteUrl: string): boolean {
  const secret = process.env.MESSAGING_IMAGE_SECRET;
  if (!secret || !source || source.length > 2000 || !/^[a-f0-9]{64}$/.test(supplied) || !allowedMessagingImageSource(source, siteUrl, platformMediaHost())) return false;
  try {
    const url = new URL(source);
    if (url.protocol !== 'https:' || url.username || url.password) return false;
    return timingSafeEqual(Buffer.from(supplied, 'hex'), Buffer.from(signature(source, secret), 'hex'));
  } catch { return false; }
}

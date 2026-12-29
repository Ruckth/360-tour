/**
 * What a villa needs before guests see it, shared by the publish mutations and the villa editor.
 * Only the price and a photo hold publishing back; the rest are advice. Villas already live stay live.
 */
import { realPictures } from './pictures';

export const PHOTOS_WANTED = 3;

export function publishChecklist(
  villa: { pricePerNight: number; images: readonly string[]; description: string },
  roomCount: number,
) {
  const photos = realPictures(villa.images).length;
  /** `needed` holds publishing back; `advised` is only a warning. */
  const state = (done: boolean, needed = false) => (done ? 'done' : needed ? 'needed' : 'advised') as 'done' | 'needed' | 'advised';
  return [
    { tab: 'details', label: 'Price per night', state: state(villa.pricePerNight > 0, true) },
    { tab: 'photos', label: `Photos: ${photos} of ${PHOTOS_WANTED}`, state: state(photos >= PHOTOS_WANTED, photos === 0) },
    { tab: 'details', label: 'Description', state: state(Boolean(villa.description.trim())) },
    { tab: 'tourScenes', label: '360° rooms', state: state(roomCount > 0) },
  ] as const;
}

/** Why publishing is refused, or null. One photo is enough to publish. */
export function publishBlocker(villa: { pricePerNight: number; images: readonly string[] }): string | null {
  if (!(villa.pricePerNight > 0)) return 'Set a price per night before publishing';
  if (!realPictures(villa.images).length) return 'Add at least one photo before publishing';
  return null;
}

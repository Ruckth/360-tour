/**
 * Demo pictures that can't stand for a villa: an AI-made garden (taken out of the app) and a stock
 * photo of a dinner plate. Villa rows saved earlier still name them.
 */
const RETIRED_PICTURES: readonly string[] = [
  '/garden-image.webp', '/garden-image.jpg',
  'https://images.unsplash.com/photo-1414235077428-338989a2e8c0?w=1200&h=800&fit=crop',
];

/** The pictures that may be shown as this villa, for guests, chat cards and the publish check. */
export const realPictures = (images: readonly string[]) => images.filter((src) => !RETIRED_PICTURES.includes(src));

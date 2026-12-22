/*
 * Slugs for new tracking links, made from the link's name: the short New link form (link-quick.ts) and the Ask AI
 * "Make a tracking link" card use the same rule. validateMarketingSlug (marketingSlugs.ts) still has the last word.
 */

/** Link slugs are at most 32 characters (convex/shared/marketingSlugs.ts). */
export const LINK_SLUG_MAX = 32;

/**
 * 'Instagram · Bio' -> 'instagram-bio'. Cut at a dash so it stays within the slug limit.
 * A name with no Latin letters or digits gives '' (the caller keeps its fallback).
 */
export function slugFromName(name: string): string {
  const words = name
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '');
  if (words.length <= LINK_SLUG_MAX) return words;
  const cut = words.slice(0, LINK_SLUG_MAX + 1);
  const dash = cut.lastIndexOf('-');
  return (dash > 0 ? cut.slice(0, dash) : cut.slice(0, LINK_SLUG_MAX)).replace(/-+$/, '');
}

/** `base`, then base-2, base-3 …, cut so the number still fits the slug limit. */
export function numberedSlug(base: string, n: number): string {
  if (n <= 1) return base;
  const suffix = `-${n}`;
  return `${base.slice(0, LINK_SLUG_MAX - suffix.length).replace(/-+$/, '')}${suffix}`;
}

/** The first of base, base-2, base-3 … that isn't `taken`; the base itself after 99 tries, for the slug check to report. */
export function freeSlug(base: string, taken: (slug: string) => boolean): string {
  for (let n = 1; n <= 99; n += 1) {
    const slug = numberedSlug(base, n);
    if (!taken(slug)) return slug;
  }
  return base;
}

/** A short slug for a name slugFromName can't spell (e.g. Thai), like 'link-k3q7'. */
export function fallbackSlug(random: () => number = Math.random): string {
  const letters = 'abcdefghjkmnpqrstuvwxyz23456789';
  let tail = '';
  for (let index = 0; index < 4; index += 1) tail += letters[Math.floor(random() * letters.length)];
  return `link-${tail}`;
}

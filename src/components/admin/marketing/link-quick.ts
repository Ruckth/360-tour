import type { CampaignOption } from "./types";

// Helpers for the short New link form: a slug made from the name, the campaign this device used
// last, what a campaign made from the form reports as, and copying a link once it has been saved.

/** Link slugs are at most 32 characters (convex/shared/marketingSlugs.ts). */
export const LINK_SLUG_MAX = 32;

/**
 * "Instagram · Bio" -> "instagram-bio". Cut at a dash so it stays within the slug limit.
 * A name with no Latin letters or digits gives "" (the caller keeps its fallback).
 */
export function slugFromName(name: string): string {
  const words = name
    .normalize("NFKD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "");
  if (words.length <= LINK_SLUG_MAX) return words;
  const cut = words.slice(0, LINK_SLUG_MAX + 1);
  const dash = cut.lastIndexOf("-");
  return (dash > 0 ? cut.slice(0, dash) : cut.slice(0, LINK_SLUG_MAX)).replace(/-+$/, "");
}

/** `base`, then base-2, base-3 …, cut so the number still fits the slug limit. */
export function numberedSlug(base: string, n: number): string {
  if (n <= 1) return base;
  const suffix = `-${n}`;
  return `${base.slice(0, LINK_SLUG_MAX - suffix.length).replace(/-+$/, "")}${suffix}`;
}

/** The first of base, base-2, base-3 … that isn't `taken`; the base itself after 99 tries, for the slug check to report. */
export function freeSlug(base: string, taken: (slug: string) => boolean): string {
  for (let n = 1; n <= 99; n += 1) {
    const slug = numberedSlug(base, n);
    if (!taken(slug)) return slug;
  }
  return base;
}

/** A short slug for a name slugFromName can't spell (e.g. Thai), like "link-k3q7". */
export function fallbackSlug(random: () => number = Math.random): string {
  const letters = "abcdefghjkmnpqrstuvwxyz23456789";
  let tail = "";
  for (let index = 0; index < 4; index += 1) tail += letters[Math.floor(random() * letters.length)];
  return `link-${tail}`;
}

/** Statuses a new link can be filed under without surprising anyone. */
const OPEN_CAMPAIGN = new Set(["active", "paused", "draft"]);

/**
 * The campaign a new link starts with: the one this device used last while it is still open,
 * else the only active campaign, else none.
 */
export function defaultCampaignId(campaigns: readonly CampaignOption[], remembered: string | null): string {
  const last = remembered ? campaigns.find((campaign) => campaign._id === remembered) : undefined;
  if (last && OPEN_CAMPAIGN.has(last.status)) return last._id;
  const active = campaigns.filter((campaign) => campaign.status === "active");
  return active.length === 1 ? active[0]._id : "";
}

const LAST_CAMPAIGN_KEY = "marketing.links.lastCampaign";

/** The campaign this device last filed a link under, or null (no storage, or nothing yet). */
export function rememberedCampaign(): string | null {
  if (typeof window === "undefined") return null;
  try {
    return window.localStorage.getItem(LAST_CAMPAIGN_KEY);
  } catch {
    return null;
  }
}

export function rememberCampaign(campaignId: string) {
  try {
    window.localStorage.setItem(LAST_CAMPAIGN_KEY, campaignId);
  } catch {
    // Ignore: the next link just starts without a remembered campaign.
  }
}

const CHANNELS: readonly { match: RegExp; source: string; medium: string }[] = [
  { match: /\b(facebook|fb|meta)\b/, source: "facebook", medium: "social" },
  { match: /\b(instagram|ig|insta)\b/, source: "instagram", medium: "social" },
  { match: /\b(tiktok)\b/, source: "tiktok", medium: "social" },
  { match: /\b(line|line oa)\b/, source: "line", medium: "messaging" },
  { match: /\b(whatsapp)\b/, source: "whatsapp", medium: "messaging" },
  { match: /\b(google|maps|gbp)\b/, source: "google", medium: "organic" },
  { match: /\b(email|newsletter|mail)\b/, source: "newsletter", medium: "email" },
  { match: /\b(qr|poster|flyer|print|card)\b/, source: "print", medium: "qr" },
];

/**
 * What a campaign made from the link form reports as, guessed from the link's name.
 * Falls back to the caller's default (the form's existing "website · referral" style default).
 */
export function guessChannel(name: string, fallback: { source: string; medium: string }): { source: string; medium: string } {
  const text = name.toLowerCase();
  const hit = CHANNELS.find((channel) => channel.match.test(text));
  return hit ? { source: hit.source, medium: hit.medium } : fallback;
}

/**
 * Copies `text` once `saved` resolves. The clipboard write starts now, inside the click, so Safari
 * still treats it as the user's gesture; a browser that holds or refuses that promised write gets a
 * plain write after the save. Resolves false when the save fails or the browser refuses both; the
 * caller then points to the Copy button in the list.
 */
export async function copyWhenSaved(text: string, saved: Promise<unknown>): Promise<boolean> {
  const clipboard = typeof navigator === "undefined" ? undefined : navigator.clipboard;
  if (!clipboard) return false;
  let promised: Promise<boolean> | null = null;
  if (typeof ClipboardItem !== "undefined" && typeof clipboard.write === "function") {
    try {
      const blob = saved.then(() => new Blob([text], { type: "text/plain" }));
      promised = clipboard.write([new ClipboardItem({ "text/plain": blob })]).then(() => true, () => false);
    } catch {
      promised = null;
    }
  }
  try {
    await saved;
  } catch {
    return false;
  }
  if (promised && (await settleWithin(promised, 1000, false))) return true;
  try {
    await clipboard.writeText(text);
    return true;
  } catch {
    return false;
  }
}

/** The promise's value, or `fallback` if it hasn't settled within `ms` (or rejects). */
export async function settleWithin<T>(promise: Promise<T>, ms: number, fallback: T): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const late = new Promise<T>((resolve) => {
    timer = setTimeout(() => resolve(fallback), ms);
  });
  try {
    return await Promise.race([promise.catch(() => fallback), late]);
  } finally {
    clearTimeout(timer);
  }
}

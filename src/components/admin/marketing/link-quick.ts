import type { CampaignOption, LinkRow } from "./types";

// Helpers for the short New link form: a slug made from the name, the campaign this device used
// last, what a campaign made from the form reports as, and copying a link once it has been saved.

export { fallbackSlug, freeSlug, numberedSlug, slugFromName } from "convex/shared/linkSlugs";

/**
 * The campaign a new link starts with (89), never a paused or ended one: the one this device used last while it is
 * active, else the active campaign of the newest link staff made (from the links the page already read), else the only
 * active campaign, else none.
 */
export function defaultCampaignId(campaigns: readonly CampaignOption[], remembered: string | null, links: readonly LinkRow[] = []): string {
  const active = campaigns.filter((campaign) => campaign.status === "active");
  const open = new Set<string>(active.map((campaign) => campaign._id));
  if (remembered && open.has(remembered)) return remembered;
  // Partner links are made for a partner, not filed by staff.
  const latest = links.filter((link) => !link.affiliateId && open.has(link.campaignId))
    .reduce<LinkRow | undefined>((newest, link) => (newest && newest.createdAt >= link.createdAt ? newest : link), undefined);
  return latest?.campaignId ?? (active.length === 1 ? active[0]._id : "");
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

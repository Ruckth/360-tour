import type { api } from "convex/_generated/api";
import type { FunctionReturnType } from "convex/server";
import { benefitLabel, shortUrl } from "@/components/admin/marketing/marketing-format";

// What staff hand a guest from a chat reply or a To chase row: a coupon, a tracked link or the
// Google review link. Pure helpers, so the menus and their tests share one wording.

export type Shareables = FunctionReturnType<typeof api.marketing.touchpoints.shareables>;
export type ShareCoupon = Shareables["coupons"][number];
export type ShareLink = Shareables["links"][number];

/** The full short link for a slug on this site. */
export const shareUrl = (origin: string, slug: string) => shortUrl(origin, `/${slug}`).full;

/**
 * What a coupon puts in a message: "SONGKRAN15 https://…/songkran" with its live link, or the code
 * alone. No English words, so it reads the same in a Thai or English reply.
 */
export function couponShareText(coupon: Pick<ShareCoupon, "code" | "linkSlug">, origin: string) {
  return coupon.linkSlug ? `${coupon.code} ${shareUrl(origin, coupon.linkSlug)}` : coupon.code;
}

/** "15% off · link" or "฿500 off · code only", the line under a coupon in a picker. */
export function couponShareHint(coupon: Pick<ShareCoupon, "benefit" | "linkSlug">) {
  return `${benefitLabel(coupon.benefit)} · ${coupon.linkSlug ? `/${coupon.linkSlug}` : "code only"}`;
}

/** Campaign sources that mean the same app as a chat channel (sources are typed by staff). */
const CHANNEL_SOURCES: Record<string, readonly string[]> = {
  line: ["line", "line oa"],
  facebook: ["facebook", "fb", "messenger", "meta"],
  instagram: ["instagram", "ig"],
  whatsapp: ["whatsapp", "wa"],
  web: ["website", "web", "site", "chat"],
  email: ["email", "e-mail", "newsletter", "mail"],
  sms: ["sms", "text"],
};

export function sourceMatchesChannel(source: string, channel: string) {
  return (CHANNEL_SOURCES[channel] ?? [channel]).includes(source.trim().toLowerCase());
}

/** Links made for this chat's app first, each group in its original (newest first) order. */
export function linksForChannel<T extends Pick<ShareLink, "source">>(links: readonly T[], channel: string) {
  const mine = links.filter((link) => sourceMatchesChannel(link.source, channel));
  return { mine, others: links.filter((link) => !mine.includes(link)) };
}

/**
 * Puts `insert` into `text` at the selection [start, end), with a space either side when it would
 * otherwise touch a word. Returns the new text and where the caret goes (after the insert), or null
 * when the result would pass `max` characters.
 */
export function insertAtCursor(text: string, insert: string, start: number, end: number, max = Number.POSITIVE_INFINITY) {
  const from = Math.max(0, Math.min(start, text.length));
  const to = Math.max(from, Math.min(end, text.length));
  const before = text.slice(0, from);
  const after = text.slice(to);
  const lead = before && !/\s$/.test(before) ? " " : "";
  const trail = after && !/^\s/.test(after) ? " " : "";
  const next = `${before}${lead}${insert}${trail}${after}`;
  if (next.length > max) return null;
  const caret = before.length + lead.length + insert.length + trail.length;
  return { text: next, caret, insertedFrom: before.length + lead.length, insertedTo: before.length + lead.length + insert.length };
}

// The morning stock digest's words: the email subject and HTML, and the staff LINE text. Pure; the reads live in
// stockDigest.ts and the registrations in commerce/stockDigest.ts.
import type { Infer } from 'convex/values';
import { escapeHtml } from '../../lib/email';
import { formatStockQuantity } from '../../shared/commerce/stock';
import { LINE_EXTERNAL_BROWSER_PARAM, LINE_TEXT_MAX } from '../../shared/lineQuota';
import { itemLotsHref, branchLowStockHref, purchaseStartHref, stockExpiryHref, type PurchaseAct } from '../../shared/commerce/stockLinks';
import { DAY_MS, resortDateLabel, resortTodayIso } from '../../shared/time';
import type { stockDigestItem, stockDigestSection } from '../stockCoreTables';

export type DigestItem = Infer<typeof stockDigestItem>;
export type DigestSection = Infer<typeof stockDigestSection>;
export type DigestSections = { expired: DigestSection; out: DigestSection; low: DigestSection; expiring: DigestSection; untracked: DigestSection };
export type DigestContent = DigestSections & {
  branchId: string; branchName: string; day: string; requestVariantIds: readonly string[];
};
type SectionKey = keyof DigestSections;

/** Ends a LINE text that had to drop item lines to fit LINE_TEXT_MAX. Not everyone on the staff LINE gets the email. */
const LINE_TRIMMED = "Some lines were left out; open a section's link for the full list.";
const LINE_TRIMMED_UNLINKED = 'Some lines were left out.';

/** In the order staff should act: take expired stock off the shelf, reorder, then use what expires soon. */
const SECTIONS: readonly { key: SectionKey; title: string }[] = [
  { key: 'expired', title: 'Expired: take off the shelf' },
  { key: 'out', title: 'Out of stock: reorder now' },
  { key: 'low', title: 'Low: reorder soon' },
  { key: 'expiring', title: 'Expiring within 7 days: use first' },
  { key: 'untracked', title: 'Returned before lot tracking' },
];
/** The subject's counts, in the body's order. Placeholder lots are listed but never counted. */
const SUBJECT_COUNTS: readonly { key: SectionKey; word: string }[] = [
  { key: 'expired', word: 'expired' }, { key: 'out', word: 'out' }, { key: 'low', word: 'low' }, { key: 'expiring', word: 'expiring soon' },
];

/** Whether the digest has anything to say: placeholder lots alone are not a reason to send it. */
export function digestHasNews(sections: DigestSections) {
  return SUBJECT_COUNTS.some(({ key }) => sections[key].total > 0);
}

const totalText = (section: DigestSection) => `${section.total}${section.capped ? '+' : ''}`;
const itemName = (item: DigestItem) => (item.sku ? `${item.name} (${item.sku})` : item.name);
const quantity = (units: number, item: DigestItem) => formatStockQuantity(units, item);

/** "today", "tomorrow", "in 3 days", "4 days ago": from the digest's day to another Bangkok day. */
function relativeDay(from: string, to: string) {
  const days = Math.round((Date.parse(to) - Date.parse(from)) / DAY_MS);
  if (days === 0) return 'today';
  if (days === 1) return 'tomorrow';
  if (days === -1) return 'yesterday';
  return days > 1 ? `in ${days} days` : `${-days} days ago`;
}

function itemDetail(key: SectionKey, item: DigestItem, day: string) {
  if (key === 'out' || key === 'low') {
    const point = `reorder point ${quantity(item.reorderPoint ?? 0, item)}`;
    return item.onHand < 0 ? `below zero (−${quantity(-item.onHand, item)}) · count it · ${point}` : `${quantity(item.onHand, item)} on hand · ${point}`;
  }
  if (key === 'untracked') return `returned before lot tracking · ${quantity(item.onHand, item)} on hand · write off or count into a lot`;
  const parts = [item.lotCode ? `lot ${item.lotCode}` : 'lot not identified', `${quantity(item.onHand, item)} on hand`];
  if (item.expiresAt !== undefined) {
    const date = resortTodayIso(item.expiresAt);
    const label = resortDateLabel(date, { weekday: true, year: date.slice(0, 4) !== day.slice(0, 4) });
    parts.push(`${key === 'expired' ? 'expired' : 'expires'} ${label} (${relativeDay(day, date)})`);
  }
  return parts.join(' · ');
}

/** The filtered view a section opens. Placeholder lots sit in Lots' Expired tab. */
function sectionHref(key: SectionKey, branchId: string) {
  if (key === 'out' || key === 'low') return branchLowStockHref(branchId);
  return stockExpiryHref(key === 'expiring' ? 'week' : 'expired', branchId);
}

/** A line's own link, only when it opens something about that line alone: the item's lots, at its lot. */
const itemHref = (item: DigestItem, branchId: string) => (item.lotId ? itemLotsHref(item.variantId, branchId, item.lotId) : undefined);

/**
 * The subject, email HTML and LINE text for one branch's digest. `link` turns an app path into a full URL (undefined
 * without SITE_URL: lines then go unlinked). The section headings link to their filtered view; item lines link only to
 * their own lots. Out and Low end with a link to start buying their most urgent items: `html(act)` gives each email
 * the one its reader may use (a request, a direct order, or none); the shared LINE message carries the request link,
 * and the purchasing page turns it into an order for a buyer who may only order.
 */
export function renderStockDigest(digest: DigestContent, link: (path: string) => string | undefined) {
  const { branchId, branchName, day } = digest;
  const shown = SECTIONS.filter(({ key }) => digest[key].total > 0);
  const counts = SUBJECT_COUNTS.filter(({ key }) => digest[key].total > 0).map(({ key, word }) => `${totalText(digest[key])} ${word}`);
  const subject = `${branchName} stock, ${resortDateLabel(day, { year: false })}: ${counts.join(' · ')}`;
  const heading = `Morning stock report · ${branchName}`;
  const date = resortDateLabel(day, { weekday: true });

  // The link to start buying follows the last of Out and Low. It holds at most a request's 50 most urgent lines.
  const requestIds = digest.requestVariantIds;
  const requestAfter: SectionKey | null = !requestIds.length ? null : digest.low.total > 0 ? 'low' : digest.out.total > 0 ? 'out' : null;
  const unlisted = digest.out.capped || digest.low.capped || digest.out.total + digest.low.total > requestIds.length;
  const actItems = unlisted
    ? requestIds.length === 1 ? 'the most urgent item' : `the ${requestIds.length} most urgent items`
    : requestIds.length === 1 ? 'this item' : `these ${requestIds.length} items`;
  const actText = (act: PurchaseAct) => `Start a purchase ${act === 'order' ? 'order' : 'request'} for ${actItems}`;
  const actUrl = (act: PurchaseAct) => (requestAfter ? link(purchaseStartHref(act, requestIds, branchId)) : undefined);

  const anchor = (url: string | undefined, text: string) => (url ? `<a href="${escapeHtml(url)}">${escapeHtml(text)}</a>` : escapeHtml(text));
  const html = (act?: PurchaseAct) => `<h2 style="margin: 0 0 4px;">${escapeHtml(heading)}</h2><p style="margin: 0; color: #666;">${escapeHtml(date)}</p>`
    + shown.map(({ key, title }) => {
      const section = digest[key];
      const url = link(sectionHref(key, branchId));
      const lines = section.items.map(item => {
        const own = itemHref(item, branchId);
        return `<li>${anchor(own && link(own), itemName(item))}: ${escapeHtml(itemDetail(key, item, day))}</li>`;
      }).join('');
      const rest = section.total - section.items.length;
      const more = rest > 0 || section.capped ? `<p style="margin: 4px 0 0;">${anchor(url, `And ${rest}${section.capped ? '+' : ''} more: open all ${totalText(section)} →`)}</p>` : '';
      const startUrl = act && key === requestAfter ? actUrl(act) : undefined;
      const request = act && startUrl ? `<p style="margin: 8px 0 0;">${anchor(startUrl, `${actText(act)} →`)}</p>` : '';
      return `<h3 style="margin: 20px 0 6px;">${anchor(url, `${title} (${totalText(section)})`)}</h3><ul style="margin: 0; padding-left: 20px;">${lines}</ul>${more}${request}`;
    }).join('')
    + `<p style="color: #999; font-size: 12px; margin-top: 32px;">You get this as a stock lead or buyer at ${escapeHtml(branchName)}. The owner can turn this report off in Stock settings.</p>`;

  // LINE: the links open in the phone's browser, where staff are signed in (openExternalBrowser is LINE's own parameter).
  const lineUrl = (path: string) => {
    const url = link(path);
    return url ? `${url}${url.includes('?') ? '&' : '?'}${LINE_EXTERNAL_BROWSER_PARAM}=1` : undefined;
  };
  const lineText = (shownItems: ReadonlyMap<SectionKey, number>) => [`${heading} · ${date}`, ...shown.flatMap(({ key, title }) => {
    const section = digest[key];
    const count = shownItems.get(key) ?? 0;
    const rest = section.total - count;
    const url = lineUrl(sectionHref(key, branchId));
    const requestLink = key === requestAfter ? lineUrl(purchaseStartHref('request', requestIds, branchId)) : undefined;
    return [
      '', `${title} (${totalText(section)})`,
      ...section.items.slice(0, count).map(item => `• ${itemName(item)}: ${itemDetail(key, item, day)}`),
      ...(rest > 0 || section.capped ? [`And ${rest}${section.capped ? '+' : ''} more.`] : []),
      ...(url ? [`All at ${branchName}: ${url}`] : []),
      ...(requestLink ? [`${actText('request')}: ${requestLink}`] : []),
    ];
  })].join('\n');
  // Too long for one LINE message: drop item lines, from the fullest section and the bottom up, never a heading or link.
  const shownItems = new Map(shown.map(({ key }) => [key, digest[key].items.length]));
  let trimmed = false;
  const note = link(sectionHref('low', branchId)) ? LINE_TRIMMED : LINE_TRIMMED_UNLINKED;
  const withNote = (text: string) => (trimmed ? `${text}\n\n${note}` : text);
  let line = lineText(shownItems);
  while (withNote(line).length > LINE_TEXT_MAX) {
    const fullest = [...shownItems].reduce<[SectionKey, number] | null>((most, entry) => (entry[1] > 0 && (!most || entry[1] >= most[1]) ? entry : most), null);
    if (!fullest) break;
    shownItems.set(fullest[0], fullest[1] - 1);
    trimmed = true;
    line = lineText(shownItems);
  }
  return { subject, html, line: withNote(line).slice(0, LINE_TEXT_MAX) };
}

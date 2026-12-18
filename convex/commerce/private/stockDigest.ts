// The morning stock digest's reads and words. Registrations live in commerce/stockDigest.ts.
import type { Infer } from 'convex/values';
import type { Id } from '../../_generated/dataModel';
import type { QueryCtx } from '../../_generated/server';
import { readStockPolicy, validStaffEmail } from '../../auth/model';
import { readBranch } from '../../branches/model';
import { escapeHtml } from '../../lib/email';
import { STAFF_EMAIL_MAX_RECIPIENTS } from '../../messaging/model';
import { reorderAlert } from '../../shared/commerce/stock';
import { lowStockHref, stockExpiryHref, stockItemHref } from '../../shared/commerce/stockLinks';
import { resortTodayIso } from '../../shared/time';
import type { stockDigestItem, stockDigestSection } from '../stockCoreTables';
import { activeAtBranch, morningDigestOn } from './stockAccess';
import { isPlaceholderLot } from './stockExpansionLedger';
import { lotsInExpiryWindow } from './stockExpiry';
import { readStockLevel, stockRead } from './stockLedger';

export type DigestItem = Infer<typeof stockDigestItem>;
export type DigestSection = Infer<typeof stockDigestSection>;
export type DigestSections = { low: DigestSection; out: DigestSection; expiring: DigestSection; expired: DigestSection };

/** Lines listed per section; the total and the section's view cover the rest. */
const DIGEST_ITEMS_SHOWN = 10;
/** Reorder points per scheduled page. Each costs at most four reads (point, balance, item, product). */
const DIGEST_REORDER_PAGE = 200;
/** Lot sections count as the Lots tabs do: up to 100, then "100+". */
const DIGEST_LOT_COUNT_CAP = 100;
/** Stock grants read at a branch to find its leads and buyers. */
const DIGEST_GRANTS_READ = 200;
/** Balances search takes at most this many characters. */
const SEARCH_MAX = 100;

export const emptyDigestSection = (): DigestSection => ({ total: 0, capped: false, items: [] });

function withItem(section: DigestSection, item: DigestItem): DigestSection {
  return {
    ...section, total: section.total + 1,
    items: section.items.length < DIGEST_ITEMS_SHOWN ? [...section.items, item] : section.items,
  };
}

/**
 * Whether the branch should get today's digest: it is active, its switch is on, and no digest for this
 * Bangkok day exists yet. Read before the first page and again before the claim.
 */
export async function digestWanted(ctx: QueryCtx, branchId: Id<'branches'>, day: string) {
  const [branch, policy, existing] = await Promise.all([
    readBranch(ctx, branchId),
    readStockPolicy(ctx, branchId),
    ctx.db.query('stockDigests').withIndex('by_branchId_and_day', q => q.eq('branchId', branchId).eq('day', day)).first(),
  ]);
  return branch?.state === 'active' && morningDigestOn(policy) && existing === null;
}

/** An item as Balances lists it: active, on an active product (stockBalanceRow's status). Null otherwise. */
async function activeStockItem(ctx: QueryCtx, variantId: Id<'productVariants'>) {
  const variant = await stockRead(ctx, () => ctx.db.get(variantId));
  if (variant?.status !== 'active') return null;
  const product = variant.productName ? null : await stockRead(ctx, () => ctx.db.get(variant.productId));
  if ((variant.productStatus ?? product?.status ?? 'archived') !== 'active') return null;
  const productName = variant.productName ?? product?.name ?? variant.label;
  return { name: `${productName} · ${variant.label}`, productName, sku: variant.sku };
}

/**
 * One page of the branch's reorder points, read as Balances' Low stock view reads them: an item with a reorder
 * point and a balance is low (isLowStock) or out (none or less on hand). Never-stocked items are neither.
 * Low lines open the Low stock view; an out line opens Balances searched for that item, which shows its Out badge.
 */
export async function readReorderAlerts(
  ctx: QueryCtx, branchId: Id<'branches'>, cursor: string | null, found: { low: DigestSection; out: DigestSection },
) {
  const page = await ctx.db.query('stockReorderPoints').withIndex('by_branchId_and_variantId', q => q.eq('branchId', branchId))
    .paginate({ numItems: DIGEST_REORDER_PAGE, cursor });
  const alerts = await Promise.all(page.page.map(async point => {
    if (point.quantity === undefined) return null;
    const balance = await readStockLevel(ctx, branchId, point.variantId);
    const alert = balance && reorderAlert(balance.onHand, point.quantity);
    const item = alert ? await activeStockItem(ctx, point.variantId) : null;
    return alert && balance && item ? { alert, item, onHand: balance.onHand, reorderPoint: point.quantity } : null;
  }));
  let { low, out } = found;
  for (const row of alerts) {
    if (!row) continue;
    const line: DigestItem = {
      name: row.item.name, ...(row.item.sku ? { sku: row.item.sku } : {}), onHand: row.onHand, reorderPoint: row.reorderPoint,
      href: row.alert === 'low' ? lowStockHref() : stockItemHref((row.item.sku ?? row.item.productName).slice(0, SEARCH_MAX)),
    };
    if (row.alert === 'low') low = withItem(low, line);
    else out = withItem(out, line);
  }
  return { low, out, isDone: page.isDone, continueCursor: page.continueCursor };
}

/** Lots with stock in one expiry window (the Lots tab's rule), soonest first. Each line opens that tab. */
export async function readExpiryLots(ctx: QueryCtx, branchId: Id<'branches'>, window: 'expired' | 'week', now: number): Promise<DigestSection> {
  const rows = await stockRead(ctx, () => lotsInExpiryWindow(ctx, branchId, window, now).take(DIGEST_LOT_COUNT_CAP + 1));
  const items = await Promise.all(rows.slice(0, DIGEST_ITEMS_SHOWN).map(async (row): Promise<DigestItem> => {
    const [lot, variant] = await Promise.all([stockRead(ctx, () => ctx.db.get(row.lotId)), stockRead(ctx, () => ctx.db.get(row.variantId))]);
    // The placeholder lot for units returned before tracking has no real code or date.
    const identified = lot !== null && !isPlaceholderLot(lot.code);
    return {
      name: [variant?.productName, variant?.label].filter(Boolean).join(' · ') || 'Stock item',
      ...(variant?.sku ? { sku: variant.sku } : {}), onHand: row.onHand,
      ...(identified ? { lotCode: lot.code, expiresAt: row.expiresAt } : {}),
      href: stockExpiryHref(window),
    };
  }));
  return { total: Math.min(rows.length, DIGEST_LOT_COUNT_CAP), capped: rows.length > DIGEST_LOT_COUNT_CAP, items };
}

/**
 * The branch's stock leads and buyers who can be emailed: bound staff the app treats as active there (owner, or
 * assigned to the branch; invitations and removed staff never count), each address once. Anyone without a
 * usable address is left out.
 */
export async function digestRecipients(ctx: QueryCtx, branchId: Id<'branches'>) {
  const grants = await stockRead(ctx, () => ctx.db.query('stockGrants').withIndex('by_branch_staff', q => q.eq('branchId', branchId)).take(DIGEST_GRANTS_READ));
  const staff = await Promise.all(grants.filter(grant => grant.roles.lead || grant.roles.buyer)
    .map(grant => stockRead(ctx, () => ctx.db.get(grant.staffGrantId))));
  const emails = new Set<string>();
  for (const row of staff) {
    if (!activeAtBranch(row, branchId)) continue;
    const email = usableEmail(row.email);
    if (email) emails.add(email);
  }
  return [...emails].sort().slice(0, STAFF_EMAIL_MAX_RECIPIENTS);
}

function usableEmail(raw: string) {
  try {
    return validStaffEmail(raw);
  } catch {
    return null;
  }
}

// ── Words ────────────────────────────────────────────────────────────────

/** Most urgent first. `word` names the count in the subject. */
const SECTIONS = [
  { key: 'out', title: 'Out of stock', word: 'out' },
  { key: 'low', title: 'Low stock', word: 'low' },
  { key: 'expired', title: 'Expired lots still in stock', word: 'expired' },
  { key: 'expiring', title: 'Lots expiring in the next 7 days', word: 'expiring' },
] as const;

/** 18 Dec 2026, for a Bangkok calendar day (YYYY-MM-DD). */
const dayLabel = (day: string) =>
  new Date(`${day}T00:00:00Z`).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric', timeZone: 'UTC' });

function itemDetail(key: (typeof SECTIONS)[number]['key'], item: DigestItem) {
  const onHand = `${item.onHand} on hand`;
  if (key === 'low' || key === 'out') return `${onHand}, reorder at ${item.reorderPoint ?? 0}`;
  const lot = item.lotCode ? `lot ${item.lotCode}` : 'lot not identified';
  const date = item.expiresAt === undefined ? null : `${key === 'expired' ? 'expired' : 'expires'} ${dayLabel(resortTodayIso(item.expiresAt))}`;
  return [lot, onHand, date].filter(Boolean).join(', ');
}

const itemName = (item: DigestItem) => (item.sku ? `${item.name} (${item.sku})` : item.name);
const totalText = (section: DigestSection) => `${section.total}${section.capped ? '+' : ''}`;

/** The email subject, HTML and LINE text for one branch's digest. Links need the site's address; without it lines go unlinked. */
export function renderStockDigest(digest: { branchName: string; day: string } & DigestSections, siteUrl: string | undefined) {
  const url = (href: string) => (siteUrl ? `${siteUrl}${href}` : undefined);
  const date = dayLabel(digest.day);
  const shown = SECTIONS.filter(section => digest[section.key].total > 0);
  const subject = `Stock at ${digest.branchName}, ${date}: ${shown.map(section => `${totalText(digest[section.key])} ${section.word}`).join(', ')}`;

  const htmlSections = shown.map(section => {
    const data = digest[section.key];
    const lines = data.items.map(item => {
      const link = url(item.href);
      const name = escapeHtml(itemName(item));
      return `<li>${link ? `<a href="${escapeHtml(link)}">${name}</a>` : name}: ${escapeHtml(itemDetail(section.key, item))}</li>`;
    }).join('');
    const rest = data.total - data.items.length;
    const more = rest > 0 || data.capped ? `<p style="margin: 4px 0 0;">And ${rest}${data.capped ? '+' : ''} more.</p>` : '';
    return `<h3 style="margin: 20px 0 6px;">${escapeHtml(section.title)} (${totalText(data)})</h3><ul style="margin: 0; padding-left: 20px;">${lines}</ul>${more}`;
  }).join('');
  const html = `<h2 style="margin: 0 0 4px;">Morning stock digest · ${escapeHtml(digest.branchName)}</h2>`
    + `<p style="margin: 0; color: #666;">${escapeHtml(date)}</p>${htmlSections}`
    + `<p style="color: #999; font-size: 12px; margin-top: 32px;">You get this as a stock lead or buyer at ${escapeHtml(digest.branchName)}. Each line opens its list in Stock. The owner can turn this digest off in Stock settings.</p>`;

  // LINE: each run of lines that open the same view is followed by its link once.
  const text = [`Morning stock digest · ${digest.branchName} · ${date}`, ...shown.flatMap(section => {
    const data = digest[section.key];
    const out: string[] = ['', `${section.title} (${totalText(data)})`];
    data.items.forEach((item, index) => {
      out.push(`• ${itemName(item)}: ${itemDetail(section.key, item)}`);
      const link = url(item.href);
      if (link && data.items[index + 1]?.href !== item.href) out.push(link);
    });
    const rest = data.total - data.items.length;
    if (rest > 0 || data.capped) out.push(`And ${rest}${data.capped ? '+' : ''} more.`);
    return out;
  })].join('\n');
  return { subject, html, text };
}

// The morning stock digest's reads. Its words are in stockDigestText.ts; registrations in commerce/stockDigest.ts.
import type { Infer } from 'convex/values';
import type { Doc, Id } from '../../_generated/dataModel';
import type { QueryCtx } from '../../_generated/server';
import { readStockPolicy, validStaffEmail } from '../../auth/model';
import { readBranch } from '../../branches/model';
import { STAFF_EMAIL_MAX_RECIPIENTS } from '../../messaging/model';
import { reorderAlert } from '../../shared/commerce/stock';
import type { stockDigestRecipient, stockDigestRequestItem } from '../stockCoreTables';
import { activeAtBranch, morningDigestOn } from './stockAccess';
import { stockItemLabel } from './stockAvailability';
import { EXPIRY_COUNT_CAP, lotsInExpiryWindow, placeholderLotsInStock } from './stockExpiry';
import { readStockLevel, stockRead } from './stockLedger';
import { STOCK_LINE_LIMIT } from './stockOperations';
import type { DigestItem, DigestSection, DigestSections } from './stockDigestText';

type RequestItem = Infer<typeof stockDigestRequestItem>;
export type DigestRecipient = Infer<typeof stockDigestRecipient>;
type ReorderFound = { low: DigestSection; out: DigestSection; request: RequestItem[] };

/** Lines listed per section, most urgent first; the total and the section's view cover the rest. */
const DIGEST_ITEMS_SHOWN = 10;
/** Reorder points per scheduled page. Each costs at most four reads (point, balance, item, product). */
const DIGEST_REORDER_PAGE = 200;
/** Reorder points read at once to show the digest before it is sent. */
const DIGEST_PREVIEW_POINTS = 600;
/** Lead grants, then buyer grants, read at a branch to find who gets the email. */
const DIGEST_ROLE_READ = 100;

export const emptyDigestSection = (): DigestSection => ({ total: 0, capped: false, items: [] });

/** How close to running out: on hand over reorder point, lowest first (below zero before none before low). */
const urgency = (onHand: number, reorderPoint: number) => (reorderPoint > 0 ? onHand / reorderPoint : Math.sign(onHand));
const byUrgency = (a: { urgency: number; name: string }, b: { urgency: number; name: string }) =>
  a.urgency - b.urgency || a.name.localeCompare(b.name);

function withReorderItem(section: DigestSection, item: DigestItem): DigestSection {
  const rank = (row: DigestItem) => ({ urgency: urgency(row.onHand, row.reorderPoint ?? 0), name: row.name });
  const items = [...section.items, item].sort((a, b) => byUrgency(rank(a), rank(b))).slice(0, DIGEST_ITEMS_SHOWN);
  return { ...section, total: section.total + 1, items };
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

/** What a digest line says about an item: its name, SKU and unit. */
async function itemFacts(ctx: QueryCtx, variant: Doc<'productVariants'>) {
  return {
    variantId: variant._id, name: await stockItemLabel(ctx, variant),
    ...(variant.sku ? { sku: variant.sku } : {}), ...(variant.stockUnit ? { stockUnit: variant.stockUnit } : {}),
    ...(variant.purchasePack ? { packed: true } : {}),
  };
}

/** An item as Balances lists it: active, on an active product (stockBalanceRow's status). Null otherwise. */
async function activeStockItem(ctx: QueryCtx, variantId: Id<'productVariants'>) {
  const variant = await stockRead(ctx, () => ctx.db.get(variantId));
  if (variant?.status !== 'active') return null;
  const product = variant.productName ? null : await stockRead(ctx, () => ctx.db.get(variant.productId));
  if ((variant.productStatus ?? product?.status ?? 'archived') !== 'active') return null;
  return variant;
}

/**
 * One page of the branch's reorder points, read as Balances' Low stock view reads them: an item with a reorder
 * point and a balance is out (none or less on hand) or low (isLowStock). Never-stocked items are neither. Each
 * section keeps its most urgent lines; `request` keeps the most urgent of both for the purchase request link.
 */
export async function readReorderAlerts(ctx: QueryCtx, branchId: Id<'branches'>, cursor: string | null, found: ReorderFound) {
  const page = await ctx.db.query('stockReorderPoints').withIndex('by_branchId_and_variantId', q => q.eq('branchId', branchId))
    .paginate({ numItems: DIGEST_REORDER_PAGE, cursor });
  return { ...(await sortAlerts(ctx, page.page, found)), isDone: page.isDone, continueCursor: page.continueCursor };
}

/**
 * What the digest would say at this moment, in one read for the switch in Stock settings. Past
 * DIGEST_PREVIEW_POINTS reorder points its low and out lists are of the first ones and say "+" after their total.
 */
export async function digestNow(ctx: QueryCtx, branchId: Id<'branches'>, now: number): Promise<DigestSections & { requestVariantIds: Id<'productVariants'>[] }> {
  const [points, expired, expiring, untracked] = await Promise.all([
    stockRead(ctx, () => ctx.db.query('stockReorderPoints').withIndex('by_branchId_and_variantId', q => q.eq('branchId', branchId)).take(DIGEST_PREVIEW_POINTS + 1)),
    readExpiryLots(ctx, branchId, 'expired', now), readExpiryLots(ctx, branchId, 'week', now), readUntrackedLots(ctx, branchId),
  ]);
  const { low, out, request } = await sortAlerts(ctx, points.slice(0, DIGEST_PREVIEW_POINTS), { low: emptyDigestSection(), out: emptyDigestSection(), request: [] });
  const more = points.length > DIGEST_PREVIEW_POINTS, capped = (section: DigestSection) => ({ ...section, capped: more && section.total > 0 });
  return { expired, out: capped(out), low: capped(low), expiring, untracked, requestVariantIds: request.map(item => item.variantId) };
}

/** Adds the low and the out items among these reorder points to those found before. */
async function sortAlerts(ctx: QueryCtx, points: readonly Doc<'stockReorderPoints'>[], found: ReorderFound): Promise<ReorderFound> {
  const alerts = await Promise.all(points.map(async point => {
    if (point.quantity === undefined) return null;
    const balance = await readStockLevel(ctx, point.branchId, point.variantId);
    const alert = balance && reorderAlert(balance.onHand, point.quantity);
    const variant = alert ? await activeStockItem(ctx, point.variantId) : null;
    if (!alert || !balance || !variant) return null;
    return { alert, item: { ...(await itemFacts(ctx, variant)), onHand: balance.onHand, reorderPoint: point.quantity } };
  }));
  let { low, out } = found;
  const request = [...found.request];
  for (const row of alerts) {
    if (!row) continue;
    if (row.alert === 'low') low = withReorderItem(low, row.item);
    else out = withReorderItem(out, row.item);
    request.push({ variantId: row.item.variantId, name: row.item.name, urgency: urgency(row.item.onHand, row.item.reorderPoint) });
  }
  request.sort(byUrgency);
  return { low, out, request: request.slice(0, STOCK_LINE_LIMIT) };
}

/** The lines for some lot balances: the item, and the lot unless it is the placeholder (no real code or date). */
async function lotLines(ctx: QueryCtx, rows: Doc<'stockLotBalances'>[], placeholder: boolean) {
  const lines = await Promise.all(rows.slice(0, DIGEST_ITEMS_SHOWN).map(async (row): Promise<DigestItem | null> => {
    const [lot, variant] = await Promise.all([stockRead(ctx, () => ctx.db.get(row.lotId)), stockRead(ctx, () => ctx.db.get(row.variantId))]);
    if (!variant) return null;
    return {
      ...(await itemFacts(ctx, variant)), onHand: row.onHand, lotId: row.lotId,
      ...(lot && !placeholder ? { lotCode: lot.code, expiresAt: row.expiresAt } : {}),
    };
  }));
  return lines.filter(line => line !== null);
}

/**
 * Lots with stock in one expiry window (the Lots tab's rule), soonest first. Expired leaves out the placeholder
 * lots for stock returned before lot tracking: their date is a stand-in, not an expiry (see readUntrackedLots).
 */
export async function readExpiryLots(ctx: QueryCtx, branchId: Id<'branches'>, window: 'expired' | 'week', now: number): Promise<DigestSection> {
  const rows = await stockRead(ctx, () => lotsInExpiryWindow(ctx, branchId, window, now, { tracked: true }).take(EXPIRY_COUNT_CAP + 1));
  return { total: Math.min(rows.length, EXPIRY_COUNT_CAP), capped: rows.length > EXPIRY_COUNT_CAP, items: await lotLines(ctx, rows, false) };
}

/** Placeholder lots with stock: listed in a digest that goes out anyway, never a reason to send one. */
export async function readUntrackedLots(ctx: QueryCtx, branchId: Id<'branches'>): Promise<DigestSection> {
  const rows = await stockRead(ctx, () => placeholderLotsInStock(ctx, branchId).take(EXPIRY_COUNT_CAP + 1));
  return { total: Math.min(rows.length, EXPIRY_COUNT_CAP), capped: rows.length > EXPIRY_COUNT_CAP, items: await lotLines(ctx, rows, true) };
}

/** Two grants with one address get the more useful link. */
const ACT_RANK = { none: 0, order: 1, request: 2 } as const;

/**
 * The branch's stock leads and buyers who can be emailed: bound staff the app treats as active there (owner, or
 * assigned to the branch; invitations and removed staff never count), each address once, sorted. Read through the lead
 * and buyer indexes, so other stock roles never crowd them out. Anyone without a usable address is left out. Each
 * gets the purchasing link their roles allow (stockDigestRecipient). Past STAFF_EMAIL_MAX_RECIPIENTS, `dropped` says
 * how many were left out.
 */
export async function digestRecipients(ctx: QueryCtx, branchId: Id<'branches'>): Promise<{ recipients: DigestRecipient[]; dropped: number }> {
  const all = await everyRecipient(ctx, branchId);
  return { recipients: all.slice(0, STAFF_EMAIL_MAX_RECIPIENTS), dropped: Math.max(0, all.length - STAFF_EMAIL_MAX_RECIPIENTS) };
}

/**
 * The people a digest was claimed for who may still get it, with the link their roles allow now: an hour (or a
 * maintenance) can lie between the claim and the send, and someone may have lost their access or the till meanwhile.
 */
export async function stillRecipients(ctx: QueryCtx, branchId: Id<'branches'>, claimed: readonly DigestRecipient[]): Promise<DigestRecipient[]> {
  const live = new Map((await everyRecipient(ctx, branchId)).map(row => [row.email, row]));
  return claimed.flatMap(({ email }) => live.get(email) ?? []);
}

async function everyRecipient(ctx: QueryCtx, branchId: Id<'branches'>): Promise<DigestRecipient[]> {
  const [leads, buyers, policy] = await Promise.all([
    stockRead(ctx, () => ctx.db.query('stockGrants').withIndex('by_branch_lead', q => q.eq('branchId', branchId).eq('roles.lead', true)).take(DIGEST_ROLE_READ)),
    stockRead(ctx, () => ctx.db.query('stockGrants').withIndex('by_branch_buyer', q => q.eq('branchId', branchId).eq('roles.buyer', true)).take(DIGEST_ROLE_READ)),
    stockRead(ctx, () => readStockPolicy(ctx, branchId)),
  ]);
  const directOrder = policy?.directOrder ?? false;
  const roles = new Map([...leads, ...buyers].map(grant => [grant.staffGrantId, grant.roles]));
  const staff = await Promise.all([...roles.keys()].map(id => stockRead(ctx, () => ctx.db.get(id))));
  const byEmail = new Map<string, DigestRecipient>();
  for (const row of staff) {
    if (!activeAtBranch(row, branchId)) continue;
    const email = usableEmail(row.email);
    const role = roles.get(row._id);
    if (!email || !role) continue;
    // As purchasing allows it: Requesters raise requests; a buyer orders directly only where the branch allows it.
    const act = role.requester ? 'request' as const : role.buyer && directOrder ? 'order' as const : undefined;
    const known = byEmail.get(email);
    if (!known || ACT_RANK[act ?? 'none'] > ACT_RANK[known.act ?? 'none']) byEmail.set(email, act ? { email, act } : { email });
  }
  return [...byEmail.values()].sort((a, b) => (a.email < b.email ? -1 : a.email > b.email ? 1 : 0));
}

function usableEmail(raw: string) {
  try {
    return validStaffEmail(raw);
  } catch {
    return null;
  }
}

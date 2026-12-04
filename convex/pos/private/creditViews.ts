import type { Doc, Id } from '../../_generated/dataModel';
import type { QueryCtx } from '../../_generated/server';
import { COMMERCE_LIMITS, isCredit } from '../../shared/commerce';
import { readOrderProjection } from './orderLifecycle';

/**
 * Prepaid credit is never spent by id, and no credit account id reaches the browser (Customers Phase
 * 4c): Checkout's views name credit by amount only. These helpers find which voucher ids on a receipt
 * are credit accounts and take them out of what is sent.
 */

type Line = Doc<'orderLines'>;
type Snapshot = NonNullable<Line['saleSnapshot']>;
type Correction = Doc<'orderCorrections'>;

/**
 * The credit accounts among a receipt's funding vouchers: those it already read (`read`, by id), plus
 * any named only by a goodwill discount, each read once (at most the receipt's funding-voucher limit).
 */
export async function creditIds(ctx: QueryCtx, lines: readonly Line[], read: ReadonlyMap<Id<'vouchers'>, Doc<'vouchers'> | null>) {
  const ids = new Set<Id<'vouchers'>>();
  for (const [id, voucher] of read) if (voucher && isCredit(voucher)) ids.add(id);
  const unread = [...new Set(lines.flatMap(line => (line.saleSnapshot?.goodwillDiscounts ?? []).map(item => item.voucherId)))]
    .filter(id => !read.has(id)).slice(0, COMMERCE_LIMITS.sale.distinctFundingVouchers);
  for (const id of unread) {
    const voucher = await readOrderProjection(ctx, () => ctx.db.get(id));
    if (voucher && isCredit(voucher)) ids.add(id);
  }
  return ids;
}

/** A row without credit account ids: credit cells and discounts keep their amount, a top-up its content without the account. */
export function withoutCreditIds<T extends Pick<Line, 'saleSnapshot' | 'topUp'>>(line: T, credit: ReadonlySet<Id<'vouchers'>>) {
  const snapshot = line.saleSnapshot;
  if (!snapshot || (!credit.size && !line.topUp)) return line;
  const cells = (list: Snapshot['tenderCells']) =>
    list.map(cell => cell.kind === 'voucher' && credit.has(cell.voucherId) ? { kind: 'credit' as const, amount: cell.amount } : cell);
  const masked = {
    ...snapshot,
    tenderCells: cells(snapshot.tenderCells),
    goodwillDiscounts: snapshot.goodwillDiscounts.map(item => credit.has(item.voucherId) ? { credit: true as const, amount: item.amount } : item),
    // A content's own tender cells (a package's or product's share of each payment) name the funding voucher too.
    contents: snapshot.contents.map(({ voucherId, tenderCells, ...content }) => ({
      ...content, tenderCells: cells(tenderCells), ...(line.topUp ? { credit: true as const } : voucherId ? { voucherId } : {}),
    })),
  };
  return { ...line, saleSnapshot: masked };
}

/** A receipt's voucher tenders as sent: credit by amount only (`credit`), gift vouchers as before. */
export function withoutCreditTenders<T extends { voucherId?: Id<'vouchers'>; amount: number }>(tenders: readonly T[], credit: ReadonlySet<Id<'vouchers'>>) {
  return tenders.map(tender => {
    if (!tender.voucherId || !credit.has(tender.voucherId)) return tender;
    const { voucherId: _hidden, ...rest } = tender;
    void _hidden;
    return { ...rest, credit: true as const };
  });
}

/**
 * Corrections as sent (the receipt's latest and the paged history alike): a void's restoration to
 * prepaid credit names no account (`credit: true`), gift vouchers as stored. Each voucher is read once.
 */
export async function maskedCorrections(ctx: QueryCtx, rows: readonly Correction[]) {
  const read = new Map<Id<'vouchers'>, boolean>();
  const credit = async (id: Id<'vouchers'>) => {
    if (!read.has(id)) {
      const voucher = await readOrderProjection(ctx, () => ctx.db.get(id));
      read.set(id, Boolean(voucher && isCredit(voucher)));
    }
    return read.get(id)!;
  };
  return await Promise.all(rows.map(async row => {
    if (!row.voucherRestorations?.length) return row;
    const voucherRestorations = await Promise.all(row.voucherRestorations.map(async item =>
      await credit(item.voucherId) || await credit(item.creditedVoucherId) ? { credit: true as const, paid: item.paid, goodwill: item.goodwill } : item));
    return { ...row, voucherRestorations };
  }));
}

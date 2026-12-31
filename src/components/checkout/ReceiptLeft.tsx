import { formatMoney } from "@/shared/format";
import { formatResort } from "@/shared/format/dates";
import { lastUsableAt } from "convex/shared/commerce/validity";
import type { VoucherTender } from "./checkout-ui";

export type PackageLeft = { name: string; left: number; total: number; expiresAt: number };

/** Past this many, dots can't be counted: the words say it alone. */
const DOTS = 20;
const until = (expiresAt: number | null) => expiresAt === null ? "" : `, use by ${formatResort(lastUsableAt(expiresAt), "d MMM yyyy")}`;

/**
 * What is still on the vouchers and packages that paid: the words, and a bar or dots with the used part filled.
 * Lines and characters only, so it also comes out on paper with background printing off.
 */
export function ReceiptLeft({ tenders = [], packages = [] }: { tenders?: VoucherTender[]; packages?: PackageLeft[] }) {
  const vouchers = tenders.flatMap((tender) => tender.left ? [{ ...tender, left: tender.left }] : []);
  if (!vouchers.length && !packages.length) return null;
  return (
    <ul className="mt-3 grid gap-2 border-t border-dashed border-border pt-2 text-xs" data-testid="receipt-left">
      {vouchers.map(({ _id, codeMask, left }) => (
        <li key={_id} className="grid gap-1">
          <span>Voucher {codeMask}: {left.amount ? `${formatMoney(left.amount)} left${until(left.expiresAt)}` : "nothing left"}</span>
          <span aria-hidden className="block h-2 overflow-hidden border border-current">
            <span data-used className="block h-full border-t-8 border-current opacity-50" style={{ width: `${Math.round(100 * (1 - Math.min(1, left.amount / (left.of || 1))))}%` }} />
          </span>
        </li>
      ))}
      {packages.map((row, index) => (
        <li key={index} className="grid gap-1">
          <span>{row.name}: {row.left ? `${row.left} of ${row.total} sessions left${until(row.expiresAt)}` : "no sessions left"}</span>
          {row.total <= DOTS ? <span aria-hidden className="tracking-widest">{"●".repeat(Math.max(0, row.total - row.left))}{"○".repeat(Math.min(row.left, row.total))}</span> : null}
        </li>
      ))}
    </ul>
  );
}

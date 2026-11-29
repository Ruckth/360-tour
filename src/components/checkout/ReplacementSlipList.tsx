"use client";

import { lastUsableAt } from "convex/shared/commerce/validity";
import { cn } from "@/lib/utils";
import type { OrderView, ReturnRecord } from "./backend";
import { voucherMasks } from "./checkout-ui";
import { useCommerceCopy } from "./commerce-copy";

/**
 * Each replacement voucher the guest is handed: its full code, value and last usable day, and the
 * masked code of the voucher it replaces, so two equal ฿500 slips go to the right guests (D8).
 */
export function ReplacementSlipList({ slips, view, codes, onReceipt = false }: {
  slips: ReturnRecord["giftSlips"]; view: OrderView; codes?: ReadonlyMap<string, string>; onReceipt?: boolean;
}) {
  const { t, money, date } = useCommerceCopy();
  const masks = voucherMasks(view, codes);
  return (
    <section data-screen-only={onReceipt ? "" : undefined} data-replacement-vouchers="" aria-label={t("returns.replacementVouchers")}
      className={cn("grid gap-1.5 rounded-lg border border-dashed border-border px-3 py-2 font-sans text-sm", onReceipt && "print:hidden")}>
      <h3 className="font-semibold">{t("returns.replacementVouchers")}</h3>
      <ul className="grid gap-2">
        {slips.map((slip) => {
          const original = masks.get(slip.replaces);
          return (
            <li key={slip.voucherId} data-gift-slip="" className="grid gap-0.5 [overflow-wrap:anywhere]">
              <span data-gift-slip-voucher="">
                {slip.expiresAt === null
                  ? t("returns.newVoucherNoExpiry", { code: slip.code, amount: money(slip.amount) })
                  : t("returns.newVoucher", { code: slip.code, amount: money(slip.amount), date: date(lastUsableAt(slip.expiresAt)) })}
              </span>
              {original ? <span data-gift-slip-replaces="" className="text-xs text-muted-foreground">{t("returns.slipReplaces", { code: original })}</span> : null}
            </li>
          );
        })}
      </ul>
    </section>
  );
}

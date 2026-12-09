"use client";

import { calendarIntlLocale } from "convex/shared/dates";
import { satangToBaht } from "convex/shared/money";
import { useLocale, useTranslations } from "@/platform/intl";
import { cn } from "@/lib/utils";
import { currencyPrefix } from "@/lib/villas";

export type BillPriceLine = {
  key: string;
  kind: string;
  label: string;
  qty?: number;
  amountMinor: number;
};

/** Formats integer minor units (satang for THB) in the active guest locale without floating-point drift. */
export function formatMinorMoney(amountMinor: number, currency: string, locale: string): string {
  const value = satangToBaht(Math.abs(amountMinor));
  const hasFraction = Math.abs(amountMinor) % 100 !== 0;
  const formatted = value.toLocaleString(calendarIntlLocale(locale), {
    minimumFractionDigits: hasFraction ? 2 : 0,
    maximumFractionDigits: 2,
  });
  const sign = amountMinor < 0 ? "−" : "";
  return `${sign}${currencyPrefix(currency)}${formatted}`;
}

/**
 * Shared bill price lines (W1b-3, Contract B). Independent of the initiating surface (orders,
 * massages, add-ons, gifts, desk bills): renders server-projected lines, any discount, VAT note,
 * and the authoritative server total in integer minor units.
 */
export function PriceLines({
  lines,
  currency,
  subtotalMinor,
  discountMinor = 0,
  totalMinor,
  totalLabel,
  vatIncludedNote,
  className,
}: {
  lines: readonly BillPriceLine[];
  currency: string;
  subtotalMinor?: number;
  discountMinor?: number;
  totalMinor: number;
  totalLabel?: string;
  vatIncludedNote?: string | null;
  className?: string;
}) {
  const t = useTranslations("GuestPay");
  const locale = useLocale();
  const money = (amount: number) => formatMinorMoney(amount, currency, locale);
  const showDiscount = discountMinor > 0;

  return (
    <div data-testid="pay-price-lines" className={cn("space-y-2 text-sm", className)}>
      <ul className="space-y-2">
        {lines.map((line) => (
          <li key={line.key} className="flex items-start justify-between gap-3">
            <span className="min-w-0 break-words text-foreground">
              {line.qty && line.qty > 1 ? <span className="mr-1.5 font-medium text-muted-foreground tabular-nums">{line.qty} ×</span> : null}
              {line.label}
            </span>
            <span className="shrink-0 font-medium text-foreground tabular-nums">{money(line.amountMinor)}</span>
          </li>
        ))}
      </ul>

      {showDiscount ? (
        <div className="space-y-1.5 border-t border-border pt-2">
          {subtotalMinor !== undefined ? (
            <div className="flex justify-between gap-3 text-muted-foreground">
              <span>{t("subtotal")}</span>
              <span className="tabular-nums">{money(subtotalMinor)}</span>
            </div>
          ) : null}
          <div data-testid="pay-discount-line" className="flex justify-between gap-3 font-medium text-gold-text">
            <span>{t("discount")}</span>
            <span className="tabular-nums">−{money(discountMinor)}</span>
          </div>
        </div>
      ) : null}

      <div className="flex items-baseline justify-between gap-3 border-t border-border pt-2.5 text-base font-semibold text-foreground">
        <span>{totalLabel ?? t("total")}</span>
        <span data-testid="guest-pay-total" className="tabular-nums">{money(totalMinor)}</span>
      </div>

      {vatIncludedNote ? (
        <p className="text-xs text-muted-foreground">{vatIncludedNote}</p>
      ) : null}
    </div>
  );
}

import { formatDate, formatMoney } from "@/shared/format";
import { useLocale, useTranslations } from "use-intl";
import type { TripRecords } from "./TripPage";

/**
 * The payment records the resort already holds for this stay: each payment (with its desk receipt
 * number when a paid order took it) and each refund, newest first. Evidence only: the numbered guest
 * receipt document comes later (W5b-1), behind its own receipt link.
 */
export function TripReceipts({ receipts }: { receipts: TripRecords }) {
  const t = useTranslations("Trip");
  const locale = useLocale();
  return (
    <section aria-labelledby="trip-receipts" data-testid="trip-receipts" className="mt-6 rounded-2xl border border-border bg-card p-5 sm:p-6">
      <h2 id="trip-receipts" className="text-lg font-semibold text-foreground">{t("receiptsTitle")}</h2>
      {receipts.records.length === 0 ? (
        <p className="mt-2 text-sm text-muted-foreground">{t("noRecords")}</p>
      ) : (
        <ul className="mt-2 divide-y divide-border">
          {receipts.records.map((record) => {
            const show = (amount: number) => formatMoney(amount, record.currency, { locale });
            return (
              <li key={record.key} className="flex items-start justify-between gap-3 py-3 text-sm">
                <div className="min-w-0">
                  <p className="font-medium text-foreground">
                    {record.kind === "payment" ? t("recordPayment") : t("recordRefund")} · {t(`methods.${record.method}`)}
                  </p>
                  <p className="text-xs text-muted-foreground">
                    {formatDate(record.at, { locale })}
                    {record.receiptNumber ? ` · ${t("receiptNumber", { number: record.receiptNumber })}` : ""}
                  </p>
                  {record.refunded > 0 ? <p className="text-xs text-muted-foreground">{t("recordRefunded", { amount: show(record.refunded) })}</p> : null}
                  {record.refundPending > 0 ? <p className="text-xs text-foreground">{t("refundPending", { amount: show(record.refundPending) })}</p> : null}
                </div>
                <p className="shrink-0 font-semibold tabular-nums text-foreground">
                  {record.kind === "refund" ? "−" : ""}{show(record.amount)}
                </p>
              </li>
            );
          })}
        </ul>
      )}
      {receipts.more ? <p className="mt-2 text-xs text-muted-foreground">{t("moreRecords")}</p> : null}
      <p className="mt-3 text-xs text-muted-foreground">{t("receiptsNote")}</p>
    </section>
  );
}

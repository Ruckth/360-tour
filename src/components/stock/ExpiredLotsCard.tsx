import { useQuery } from "convex/react";
import type { FunctionReturnType } from "convex/server";
import { api } from "convex/_generated/api";
import type { Id } from "convex/_generated/dataModel";
import { CalendarX2 } from "lucide-react";
import type { ReactNode } from "react";
import { useTranslations } from "use-intl";
import { StatusBadge } from "@/components/admin/StatusBadge";
import { TONES } from "@/components/admin/status-tones";
import { InlineErrorBoundary } from "@/components/checkout/ErrorBoundary";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { staffDate } from "@/shared/format/dates";
import { cn } from "@/lib/utils";

export type ExpiredLotsReview = FunctionReturnType<typeof api.commerce.stockLots.expiredLotsReview>;
type ExpiredLotSummary = ExpiredLotsReview["lots"][number];
type LotName = Pick<ExpiredLotSummary, "code" | "unidentified" | "likelyTypedWrong">;
type LotsCopy = ReturnType<typeof useTranslations<"Commerce.stock.lots">>;

/** The item a lot belongs to: product, then variant label. */
export const itemName = (lot: { productName?: string; label?: string }) => [lot.productName, lot.label].filter(Boolean).join(" · ");

/** The lot's printed code as text, or the placeholder name for units returned before tracking began. */
export const lotCodeText = <Lot extends { code?: string; unidentified: boolean }>(t: LotsCopy, lot: Lot): string | Lot["code"] =>
  lot.unidentified ? t("unidentified") : lot.code;

/** The lot's printed code, or the placeholder badge for units returned before tracking began. */
export function ExpiredLotCode({ lot }: { lot: LotName }) {
  const t = useTranslations("Commerce.stock.lots");
  return (
    <span className="inline-flex flex-wrap items-center gap-1.5">
      {lot.unidentified ? <StatusBadge tone="neutral" label={t("unidentified")} /> : <span className="font-mono">{lot.code}</span>}
      {lot.likelyTypedWrong ? <StatusBadge tone="warning" label={t("likelyTypedWrong")} /> : null}
    </span>
  );
}

/** Keeps a failed lot read (expired lots, a lot's correction preview or history) inside its card or sheet, with a retry. */
export function LotsBoundary({ resetKey, children }: { resetKey: string; children?: ReactNode }) {
  return (
    <InlineErrorBoundary message="" resetKey={resetKey} renderFallback={(retry) => <LotsFailed onRetry={retry} />}>
      {children}
    </InlineErrorBoundary>
  );
}

function LotsFailed({ onRetry }: { onRetry: () => void }) {
  const t = useTranslations("Commerce.stock.lots");
  return (
    <Card role="alert" className="flex flex-wrap items-center gap-3 px-4 py-3 text-sm">
      <span className="text-destructive">{t("loadFailed")}</span>
      <Button type="button" size="sm" variant="outline" className="min-h-11 sm:min-h-9" onClick={onRetry}>{t("retry")}</Button>
    </Card>
  );
}

/** Loads the expired lots for the Balances card. */
export function ExpiredLotsSection({ branchId, onReview }: { branchId: Id<"branches">; onReview: () => void }) {
  const review = useQuery(api.commerce.stockLots.expiredLotsReview, { branchId });
  return review ? <ExpiredLotsCard review={review} onReview={onReview} /> : null;
}

/** Balances card for expired lots that still hold stock. Leads get Review; everyone else only sees the list. */
export function ExpiredLotsCard({ review, onReview }: { review: ExpiredLotsReview; onReview: () => void }) {
  const t = useTranslations("Commerce.stock.lots");
  const count = review.lots.length;
  if (count === 0) {
    return (
      <Card data-testid="expired-lots-tile" className="flex flex-wrap items-center gap-x-3 gap-y-1 px-4 py-3 text-sm">
        <CalendarX2 aria-hidden className="size-4 shrink-0 text-muted-foreground" />
        <span className="font-medium text-foreground">{t("tile")}</span>
        <span className="font-mono tabular-nums">0</span>
        <span className="text-muted-foreground">{t("nothingWaiting")}</span>
      </Card>
    );
  }
  return (
    <Card data-testid="expired-lots-card" className={cn("grid gap-3 px-4 py-3", TONES.warning.border)}>
      <div className="flex flex-wrap items-start gap-x-3 gap-y-2">
        <CalendarX2 aria-hidden className={cn("mt-0.5 size-4 shrink-0", TONES.warning.text)} />
        <div className="min-w-0 flex-1 basis-60">
          <p className="font-medium text-foreground">{t("cardTitle", { count })}</p>
          <p className="text-sm text-muted-foreground">{review.canWriteOff ? t("cardLead") : t("cardReceiver")}</p>
        </div>
        {review.canWriteOff ? (
          <Button type="button" size="sm" className="min-h-11 sm:min-h-9" onClick={onReview}>
            {t("review", { count })}
          </Button>
        ) : null}
      </div>
      {/* Scrolls inside the card on a phone instead of widening the page. */}
      <div role="region" aria-label={t("tableLabel")} tabIndex={0} className="-mx-4 overflow-x-auto px-4 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring">
        <table className="w-full min-w-[22rem] text-left text-sm">
          <thead className="admin-eyebrow border-b border-border">
            <tr>
              <th scope="col" className="py-1.5 pr-3">{t("item")}</th>
              <th scope="col" className="py-1.5 pr-3">{t("lot")}</th>
              <th scope="col" className="py-1.5 pr-3">{t("expired")}</th>
              <th scope="col" className="py-1.5 text-right">{t("onHand")}</th>
            </tr>
          </thead>
          <tbody>
            {review.lots.map((lot) => (
              <tr key={lot.lotId} className="border-b border-border/60 last:border-0">
                <td className="py-1.5 pr-3">{itemName(lot)}</td>
                <td className="py-1.5 pr-3"><ExpiredLotCode lot={lot} /></td>
                <td className="py-1.5 pr-3 whitespace-nowrap">{lot.unidentified ? "—" : staffDate(lot.expiresAt)}</td>
                <td className="py-1.5 text-right font-mono tabular-nums">{lot.onHand}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      {review.more ? <p className="text-xs text-muted-foreground">{t("more")}</p> : null}
    </Card>
  );
}

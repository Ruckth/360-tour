import { useQuery } from "convex/react";
import type { FunctionReturnType } from "convex/server";
import { api } from "convex/_generated/api";
import type { Id } from "convex/_generated/dataModel";
import { CalendarX2 } from "lucide-react";
import { useId, useState, type ReactNode } from "react";
import { useTranslations } from "use-intl";
import { StatusBadge } from "@/components/admin/StatusBadge";
import { TONES } from "@/components/admin/status-tones";
import { InlineErrorBoundary } from "@/components/checkout/ErrorBoundary";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { staffDate } from "@/shared/format/dates";
import { cn } from "@/lib/utils";
import { PHONE_LIST } from "./phone-list";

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

/** What the page puts on Review to have its sheet fetched; passed in, as the sheet itself imports this file. */
type ReviewNear = { onPointerEnter?: () => void; onFocus?: () => void };

/** Loads the expired lots for the Balances card. */
export function ExpiredLotsSection({ branchId, onReview, reviewNear }: { branchId: Id<"branches">; onReview: () => void; reviewNear?: ReviewNear }) {
  const review = useQuery(api.commerce.stockLots.expiredLotsReview, { branchId });
  return review ? <ExpiredLotsCard review={review} onReview={onReview} reviewNear={reviewNear} /> : null;
}

/** Rows of the table on a wide screen before "+N more". */
const ROWS_SHOWN = 5;

/**
 * Balances card for expired lots that still hold stock. Leads get Review, which lists the lots; everyone else can only
 * look them up here. On a phone it is one line, so the search stays in reach: a lead's lots are in the review, and
 * others open the list.
 */
export function ExpiredLotsCard({ review, onReview, reviewNear }: { review: ExpiredLotsReview; onReview: () => void; reviewNear?: ReviewNear }) {
  const t = useTranslations("Commerce.stock.lots");
  const [open, setOpen] = useState(false);
  const listId = useId();
  const { lots, canWriteOff } = review;
  const count = lots.length;
  if (count === 0) {
    return (
      <Card data-testid="expired-lots-tile" className={cn("flex flex-wrap items-center gap-x-3 gap-y-1 px-4 py-3 text-sm", PHONE_LIST)}>
        <CalendarX2 aria-hidden className="size-4 shrink-0 text-muted-foreground" />
        <span className="font-medium text-foreground">{t("tile")}</span>
        <span className="font-mono tabular-nums">0</span>
        <span className="text-muted-foreground">{t("nothingWaiting")}</span>
      </Card>
    );
  }
  const hidden = count - ROWS_SHOWN;
  return (
    <Card data-testid="expired-lots-card" className={cn("grid gap-3 px-4 py-3 max-sm:gap-2 max-sm:py-0.5", PHONE_LIST)}>
      <div className="flex flex-wrap items-center gap-x-3 gap-y-2 sm:flex-nowrap sm:items-start">
        <CalendarX2 aria-hidden className={cn("size-4 shrink-0 sm:mt-0.5", TONES.warning.text)} />
        <div className="min-w-24 flex-1 sm:min-w-0">
          <p className="font-medium text-foreground">
            <span className="sm:hidden">{t("tile")} <span className="font-mono tabular-nums">{count}</span></span>
            <span className="max-sm:hidden">{t("cardTitle", { count })}</span>
          </p>
          <p className="text-sm text-muted-foreground max-sm:hidden">{canWriteOff ? t("cardLead") : t("cardReceiver")}</p>
        </div>
        {canWriteOff ? (
          <Button type="button" size="sm" variant="ghost" className="min-h-11 sm:min-h-9" {...reviewNear} onClick={onReview}>{t("review", { count })}</Button>
        ) : (
          <Button type="button" size="sm" variant="ghost" className="min-h-11 sm:hidden" aria-expanded={open} aria-controls={listId} onClick={() => setOpen(!open)}>
            {open ? t("showLess") : t("showLots", { count })}
          </Button>
        )}
      </div>
      {canWriteOff ? null : (
        <>
          <p className="text-sm text-muted-foreground sm:hidden">{t("cardReceiver")}</p>
          <ul id={listId} hidden={!open} aria-label={t("tableLabel")} className="divide-y divide-border/60 border-t border-border/60 text-sm sm:hidden">
            {lots.map((lot) => (
              <li key={lot.lotId} className="flex items-center justify-between gap-3 py-2">
                <span className="grid min-w-0 gap-0.5">
                  <span className="[overflow-wrap:anywhere]">{itemName(lot)}</span>
                  <span className="text-xs text-muted-foreground">
                    <ExpiredLotCode lot={lot} />{lot.unidentified ? null : <> · {t("expiredOn", { date: staffDate(lot.expiresAt) })}</>}
                  </span>
                </span>
                <span className="shrink-0 font-mono tabular-nums"><span className="sr-only">{t("onHand")} </span>{lot.onHand}</span>
              </li>
            ))}
          </ul>
        </>
      )}
      <table aria-label={t("tableLabel")} className="w-full text-left text-sm max-sm:hidden">
        <thead className="admin-eyebrow border-b border-border">
          <tr>
            <th scope="col" className="py-1.5 pr-3">{t("item")}</th>
            <th scope="col" className="py-1.5 pr-3">{t("lot")}</th>
            <th scope="col" className="py-1.5 pr-3">{t("expired")}</th>
            <th scope="col" className="py-1.5 text-right">{t("onHand")}</th>
          </tr>
        </thead>
        <tbody>
          {(open ? lots : lots.slice(0, ROWS_SHOWN)).map((lot) => (
            <tr key={lot.lotId} className="border-b border-border/60 last:border-0">
              <td className="py-1.5 pr-3">{itemName(lot)}</td>
              <td className="py-1.5 pr-3"><ExpiredLotCode lot={lot} /></td>
              <td className="py-1.5 pr-3 whitespace-nowrap">{lot.unidentified ? "—" : staffDate(lot.expiresAt)}</td>
              <td className="py-1.5 text-right font-mono tabular-nums">{lot.onHand}</td>
            </tr>
          ))}
        </tbody>
      </table>
      {hidden > 0 ? (
        <Button type="button" size="sm" variant="ghost" className="justify-self-start max-sm:hidden" aria-expanded={open} onClick={() => setOpen(!open)}>
          {open ? t("showLess") : t("moreRows", { count: hidden })}
        </Button>
      ) : null}
      {review.more ? <p className={cn("text-xs text-muted-foreground", !open && "max-sm:hidden")}>{t("more")}</p> : null}
    </Card>
  );
}

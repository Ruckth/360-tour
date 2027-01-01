import { usePaginatedQuery } from "convex/react";
import { api } from "convex/_generated/api";
import type { Id } from "convex/_generated/dataModel";
import { COUNT_OVER_REASONS, COUNT_SHORT_REASONS } from "convex/shared/commerce/stockCount";
import { ArrowLeft } from "lucide-react";
import type { ReactNode } from "react";
import { SkeletonRows } from "@/components/admin/admin-bulk";
import { StatusBadge } from "@/components/admin/StatusBadge";
import { Button, ButtonLink } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { staffDateTime } from "@/shared/format/dates";
import { cn } from "@/lib/utils";
import { PHONE_LIST } from "./phone-list";
import { COUNT_STATE_TONE, countScopeText, type CountHeader, type CountState } from "./count-display";
import type { CountCopy } from "./count-errors";
import type { CountReviewLine } from "./count-review";
import { STOCK_PAGE_SIZE } from "./stock-format";

/** −2, +20, 0: a difference with a true minus sign. */
export function signed(value: number) {
  return value > 0 ? `+${value}` : value < 0 ? `−${-value}` : "0";
}

const REASON_CODES = new Set<string>([...COUNT_SHORT_REASONS, ...COUNT_OVER_REASONS]);

/** "Damaged / lost", or "Other · the note". */
export function reasonText(t: CountCopy, code: string, note?: string) {
  const label = REASON_CODES.has(code) ? t(`reasons.${code}`) : code;
  return note ? `${label} · ${note}` : label;
}

/** "Serum · L-0415", "Serum · found lot L-0440", "Serum · Lot not identified", or the item. */
export function lineName(t: CountCopy, line: Pick<CountReviewLine, "label" | "lotCode" | "lotId" | "unidentified">) {
  if (!line.lotCode) return line.label;
  const lot = line.unidentified ? t("lots.unidentified") : line.lotId ? line.lotCode : t("review.foundLot", { code: line.lotCode });
  return `${line.label} · ${lot}`;
}

/** "Whole branch · Blind · Partial": what the round counts, and how. */
export function roundKind(t: CountCopy, header: CountHeader) {
  return [countScopeText(t, header), header.blind ? t("blind") : t("blindOff"), ...(header.partial ? [t("partial")] : [])].join(" · ");
}

/** "Whole branch · Blind · started by Nok · sent 14:51". */
export function roundSubtitle(t: CountCopy, header: CountHeader) {
  const who = header.submittedAt ? t("review.sentBy", { name: header.createdByLabel, time: staffDateTime(header.submittedAt) })
    : t("review.startedBy", { name: header.createdByLabel, time: staffDateTime(header.startedAt) });
  return `${roundKind(t, header)} · ${who}`;
}

/** Back to Counts, the page title, what the round is, and its state. */
export function RoundHeading({ t, title, subtitle, state, tags = [], menu }: {
  t: CountCopy; title: string; subtitle: string; state: CountState; tags?: string[]; menu?: ReactNode;
}) {
  return (
    <div className="@container"><div className="flex flex-wrap items-start justify-between gap-x-2">
      <ButtonLink href="/admin/stock/counts" variant="ghost" size="icon" className="size-11 shrink-0" aria-label={t("send.backToCounts")}>
        <ArrowLeft aria-hidden className="size-5" />
      </ButtonLink>
      <div className="grid min-w-0 flex-1 gap-0.5 @max-[17rem]:order-last @max-[17rem]:basis-full">
        {/* The state goes under a title that needs the whole width of a phone. */}
        <div className="flex flex-wrap items-center justify-between gap-x-2 gap-y-1">
          <h2 className="font-serif text-xl font-semibold text-foreground [overflow-wrap:anywhere]">{title}</h2>
          <StatusBadge tone={COUNT_STATE_TONE[state]} label={t(`states.${state}`)} />
        </div>
        <p className="text-sm text-muted-foreground [overflow-wrap:anywhere]">{subtitle}</p>
        {tags.length ? <span className="flex flex-wrap gap-1.5 pt-1">{tags.map((tag) => <StatusBadge key={tag} tone="muted" label={tag} />)}</span> : null}
      </div>
      {menu}
    </div></div>
  );
}

/**
 * The counts this person saved in the round: what they counted and when. Never a system number: the sheet's
 * lines carry none on a blind round, and this list shows only the counted quantity.
 */
export function OwnCounts({ t, branchId, sessionId }: { t: CountCopy; branchId: Id<"branches">; sessionId: Id<"stockCountSessions"> }) {
  // Only the lines holding this person's count, read by the server (a page of everyone's could hold none of theirs).
  const lines = usePaginatedQuery(api.commerce.stockCount.countLines, { branchId, sessionId, mine: true }, { initialNumItems: STOCK_PAGE_SIZE });
  const mine = lines.results;
  const more = lines.status === "CanLoadMore" || lines.status === "LoadingMore";
  return (
    <section aria-labelledby="count-own" className="grid gap-2" data-testid="count-own">
      <h3 id="count-own" className="text-sm font-semibold">{t("waiting.yourCounts")}</h3>
      <Card className={cn("overflow-hidden", PHONE_LIST)}>
        {lines.status === "LoadingFirstPage" ? <SkeletonRows label={t("sheet.loading")} rows={3} /> : mine.length === 0 && lines.status === "Exhausted" ? (
          <p className="px-4 py-6 text-center text-sm text-muted-foreground">{t("waiting.none")}</p>
        ) : (
          <ul className="divide-y divide-border">
            {mine.map((line) => (
              <li key={line._id} className="flex items-center justify-between gap-3 px-4 py-3 text-sm">
                <span className="grid min-w-0 gap-0.5">
                  <span className="font-medium [overflow-wrap:anywhere]">{lineName(t, line)}</span>
                  {line.countedAt ? <span className="text-xs text-muted-foreground">{t("sheet.countedAt", { time: staffDateTime(line.countedAt) })}</span> : null}
                </span>
                <span className="shrink-0 text-right">
                  <span className="block text-xs text-muted-foreground">{t("waiting.yourCount")}</span>
                  <span className="text-base font-medium tabular-nums">{line.countedQty}</span>
                </span>
              </li>
            ))}
          </ul>
        )}
      </Card>
      {more ? (
        <Button type="button" variant="ghost" className="min-h-11 justify-self-start" disabled={lines.status === "LoadingMore"} onClick={() => lines.loadMore(STOCK_PAGE_SIZE)}>
          {t("history.loadMore")}
        </Button>
      ) : null}
    </section>
  );
}

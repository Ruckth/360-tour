import { usePaginatedQuery } from "convex/react";
import { api } from "convex/_generated/api";
import type { Id } from "convex/_generated/dataModel";
import { ClipboardCheck, RotateCcw } from "lucide-react";
import type { ReactNode } from "react";
import { ButtonLink } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { useQueryStatus } from "@/shared/convex/use-query-status";
import { staffTime } from "@/shared/format/dates";
import { isOpenState, type CountRoundRow } from "./count-display";
import type { CountCopy } from "./count-errors";
import { countScopeText } from "./StockCountsView";
import { STOCK_PAGE_SIZE } from "./stock-format";

/**
 * In-page cards on the Counts list, in place of a notification inbox: "waiting for your approval" for a lead who
 * may approve the open round, and "Recount with you" for a counter with lines sent back to them. A branch has at
 * most one open round, so each card reads one round.
 */
export function CountListCards({ t, branchId, rounds, lead }: { t: CountCopy; branchId: Id<"branches">; rounds: CountRoundRow[]; lead: boolean }) {
  const open = rounds.find((round) => isOpenState(round.state));
  const round = open ? { branchId, sessionId: open._id } : null;
  const review = useQueryStatus(api.commerce.stockCount.countReview, round && lead && open?.state === "review" ? round : "skip");
  const recount = usePaginatedQuery(
    api.commerce.stockCount.countLines,
    round && !lead && open?.state === "recount" ? { ...round, status: "recount" as const } : "skip",
    { initialNumItems: STOCK_PAGE_SIZE },
  );
  if (!open) return null;
  const href = `/admin/stock/counts/${open._id}` as const;
  const scope = countScopeText(t, open);
  const mine = recount.results.filter((line) => line.canCount).length;
  return (
    <>
      {review.status === "success" && review.data.permissions.canApprove ? (
        <ListCard
          testId="count-card-approve" icon={<ClipboardCheck aria-hidden className="size-5" />}
          title={t("cards.approveTitle", { count: 1 })}
          body={t("cards.approve", { kind: scope, time: open.submittedAt ? staffTime(open.submittedAt) : "" })}
          action={<ButtonLink href={href} className="min-h-11">{t("cards.review")}</ButtonLink>}
        />
      ) : null}
      {mine > 0 ? (
        <ListCard
          testId="count-card-recount" icon={<RotateCcw aria-hidden className="size-5" />}
          title={t("cards.recountTitle")}
          body={t("cards.recount", { kind: scope, count: mine })}
          action={<ButtonLink href={href} className="min-h-11">{t("cards.recountOpen")}</ButtonLink>}
        />
      ) : null}
    </>
  );
}

function ListCard({ testId, icon, title, body, action }: { testId: string; icon: ReactNode; title: string; body: string; action: ReactNode }) {
  return (
    <Card className="flex flex-wrap items-center gap-3 border-amber-300 bg-amber-50/60 p-4 dark:border-amber-800 dark:bg-amber-950/30" data-testid={testId} role="status">
      <span className="text-amber-700 dark:text-amber-300">{icon}</span>
      <span className="grid min-w-0 flex-1 basis-56 gap-0.5">
        <span className="text-sm font-semibold">{title}</span>
        <span className="text-sm text-muted-foreground [overflow-wrap:anywhere]">{body}</span>
      </span>
      {action}
    </Card>
  );
}

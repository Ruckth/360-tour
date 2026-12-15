import { usePaginatedQuery, useQuery } from "convex/react";
import { api } from "convex/_generated/api";
import { ChevronRight, ClipboardList, Plus } from "lucide-react";
import { useState } from "react";
import { useTranslations } from "use-intl";
import { EmptyState, SkeletonRows } from "@/components/admin/admin-bulk";
import { useAdminBranch } from "@/components/admin/branch/branch-context";
import { Callout } from "@/components/admin/marketing/MarketingBits";
import { StatusBadge } from "@/components/admin/StatusBadge";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import Link from "@/platform/link";
import { staffDate, staffDateTime } from "@/shared/format/dates";
import { COUNT_STATE_TONE, isOpenState, type CountRoundRow } from "./count-display";
import type { CountCopy } from "./count-errors";
import { CountListCards } from "./CountListCards";
import { StartCountSheet } from "./StartCountSheet";
import { STOCK_PAGE_SIZE } from "./stock-format";

/** "Whole branch", "Items (12)", "Bin: Shop shelf A", "Category: Spa retail". */
export function countScopeText(t: CountCopy, round: Pick<CountRoundRow, "scope" | "scopeLabel">) {
  if (round.scope.kind === "items") return t("scope.items");
  if (round.scope.kind === "bin") return t("scope.binWith", { name: round.scopeLabel });
  if (round.scope.kind === "category") return t("scope.categoryWith", { name: round.scopeLabel });
  return t("scope.branch");
}

/**
 * Stock › Counts: the branch's open round and its history. Leads start a round here; anyone with a
 * stock role can see the list. The first whole-branch count is what unlocks Block mode.
 */
export function StockCountsView() {
  const t = useTranslations("Commerce.stock.count") as unknown as CountCopy;
  const { current: branch } = useAdminBranch();
  const access = useQuery(api.commerce.stock.access, branch ? { branchId: branch.id } : "skip");
  const canRead = Boolean(access && (access.read || access.canStartCount));
  const rounds = usePaginatedQuery(
    api.commerce.stockCount.listCounts,
    branch && canRead ? { branchId: branch.id } : "skip",
    { initialNumItems: STOCK_PAGE_SIZE },
  );
  const [starting, setStarting] = useState(false);

  if (!branch) return null;
  if (access === undefined) return <SkeletonRows label={t("list.loading")} rows={3} />;
  if (!canRead) return <Callout tone="warning" title={t("list.noAccessTitle")}>{t("list.noAccess", { branch: branch.name })}</Callout>;

  const open = rounds.results.filter((round) => isOpenState(round.state));
  const history = rounds.results.filter((round) => !isOpenState(round.state));
  const viewOnly = !access.canCount && !access.canStartCount;
  const start = access.canStartCount ? (
    <Button type="button" className="min-h-11" onClick={() => setStarting(true)}>
      <Plus aria-hidden className="size-4" />
      {t("list.start")}
    </Button>
  ) : null;

  return (
    <div className="grid gap-5" data-testid="stock-counts">
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div className="grid min-w-0 gap-1">
          <h2 className="font-serif text-xl font-semibold text-foreground">{t("list.title")}</h2>
          <p className="text-sm text-muted-foreground">{t("list.description")}</p>
        </div>
        {start}
      </div>

      {viewOnly ? <Callout role="status">{t("list.viewOnly")}</Callout> : null}
      <CountListCards t={t} branchId={branch.id} rounds={rounds.results} lead={access.canStartCount} />
      {access.lastFullCountAt !== null ? (
        <p className="text-sm text-muted-foreground" data-testid="last-full-count">
          {t("list.lastFull", { branch: branch.name, date: staffDate(access.lastFullCountAt) })}
        </p>
      ) : null}

      {rounds.status === "LoadingFirstPage" ? (
        <Card className="overflow-hidden"><SkeletonRows label={t("list.loading")} rows={3} /></Card>
      ) : rounds.results.length === 0 ? (
        <Card className="overflow-hidden">
          <EmptyState action={start}>
            <span className="block font-medium text-foreground">{t("list.emptyTitle", { branch: branch.name })}</span>
            {t("list.emptyHint")}
          </EmptyState>
        </Card>
      ) : (
        <>
          {open.length ? (
            <section aria-labelledby="counts-open" className="grid gap-2">
              <h3 id="counts-open" className="text-sm font-semibold">{t("list.open")}</h3>
              <Card className="overflow-hidden"><RoundList t={t} rounds={open} /></Card>
            </section>
          ) : null}
          {history.length ? (
            <section aria-labelledby="counts-history" className="grid gap-2">
              <h3 id="counts-history" className="text-sm font-semibold">{t("list.history")}</h3>
              <Card className="overflow-hidden"><RoundList t={t} rounds={history} /></Card>
            </section>
          ) : null}
          {rounds.status === "CanLoadMore" ? (
            <Button type="button" variant="outline" className="min-h-11 justify-self-start" onClick={() => rounds.loadMore(STOCK_PAGE_SIZE)}>
              {t("list.loadMore")}
            </Button>
          ) : null}
        </>
      )}

      {starting ? (
        <StartCountSheet
          branchId={branch.id}
          branchName={branch.name}
          canStart={access.canStartCount}
          recountUnits={access.countRecountUnits}
          onClose={() => setStarting(false)}
        />
      ) : null}
    </div>
  );
}

function RoundList({ t, rounds }: { t: CountCopy; rounds: CountRoundRow[] }) {
  return (
    <ul className="divide-y divide-border">
      {rounds.map((round) => (
        <li key={round._id}>
          <Link
            href={`/admin/stock/counts/${round._id}`}
            className="flex min-h-14 items-center gap-3 px-4 py-3 text-sm transition hover:bg-muted/50 focus-visible:bg-muted focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
          >
            <ClipboardList aria-hidden className="size-4 shrink-0 text-muted-foreground" />
            <span className="grid min-w-0 flex-1 gap-0.5">
              <span className="font-medium text-foreground [overflow-wrap:anywhere]">
                {countScopeText(t, round)}
                {round.blind ? <span className="font-normal text-muted-foreground"> · {t("blind")}</span> : null}
                {round.partial ? <span className="font-normal text-muted-foreground"> · {t("partial")}</span> : null}
                {round.selfApproved ? <span className="font-normal text-muted-foreground"> · {t("review.selfApproved")}</span> : null}
              </span>
              <span className="text-xs text-muted-foreground [overflow-wrap:anywhere]">
                {t("list.started", { date: staffDateTime(round.startedAt), name: round.createdByLabel })}
                {" · "}
                {t("list.counted", { count: round.totals.counted, total: round.totals.lines })}
                {round.state === "cancelled" && round.cancelReason ? ` · “${round.cancelReason}”` : ""}
              </span>
            </span>
            <StatusBadge tone={COUNT_STATE_TONE[round.state]} label={t(`states.${round.state}`)} />
            <ChevronRight aria-hidden className="size-4 shrink-0 text-muted-foreground" />
          </Link>
        </li>
      ))}
    </ul>
  );
}

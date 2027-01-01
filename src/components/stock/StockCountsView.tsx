import { api } from "convex/_generated/api";
import type { Id } from "convex/_generated/dataModel";
import { ChevronRight, ClipboardList, Plus } from "lucide-react";
import { useState } from "react";
import { useTranslations } from "use-intl";
import { EmptyState, SkeletonRows } from "@/components/admin/admin-bulk";
import { useAdminBranch } from "@/components/admin/branch/branch-context";
import { Callout } from "@/components/admin/marketing/MarketingBits";
import { StatusBadge } from "@/components/admin/StatusBadge";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { InfoTip } from "@/components/ui/info-tip";
import Link from "@/platform/link";
import { staffDate, staffDateTime } from "@/shared/format/dates";
import { PHONE_LIST } from "./phone-list";
import { COUNT_STATE_TONE, countScopeText, isOpenState, type CountRoundRow } from "./count-display";
import type { CountCopy } from "./count-errors";
import { CountStaleCard, CountWaitingCard, useWaitingCount } from "./CountListCards";
import { CancelCountSheet } from "./CountSheetParts";
import { STOCK_PAGE_SIZE } from "./stock-format";
import { useStaffAccess } from "@/components/admin/staff-access";
import { useMayReadStock } from "./use-may-read-stock";
import { nearby, StartCountSheet } from "./lazy-sheets";
import { useKeptPaginatedQuery, useKeptQuery } from "@/shared/convex/kept-queries";
import { cn } from "@/lib/utils";

/**
 * Stock › Counts: what waits for this person on top, then the branch's open round and its history. Leads start a
 * round here; anyone with a stock role can see the list. The first whole-branch count is what unlocks Block mode.
 */
export function StockCountsView() {
  const t = useTranslations("Commerce.stock.count") as unknown as CountCopy;
  const { current: branch } = useAdminBranch();
  const access = useKeptQuery(api.commerce.stock.access, branch ? { branchId: branch.id } : "skip");
  const canRead = Boolean(access && (access.read || access.canStartCount));
  // The list is asked alongside `access` when the account already says it will be allowed (a role here, or the owner).
  const mayRead = useMayReadStock(branch?.id, access);
  const owner = useStaffAccess().role === "owner";
  const rounds = useKeptPaginatedQuery(
    api.commerce.stockCount.listCounts,
    branch && (access ? canRead : mayRead || owner) ? { branchId: branch.id } : "skip",
    { initialNumItems: STOCK_PAGE_SIZE },
  );
  const [starting, setStarting] = useState(false);
  // Held here, not on a card: the card goes as soon as its round is cancelled.
  const [cancelling, setCancelling] = useState<Id<"stockCountSessions"> | null>(null);
  const waiting = useWaitingCount({ branchId: branch?.id, rounds: rounds.results, lead: Boolean(access?.canStartCount) });

  if (!branch) return null;
  if (access === undefined) return <SkeletonRows label={t("list.loading")} rows={3} />;
  if (!canRead) return <Callout tone="warning" title={t("list.noAccessTitle")}>{t("list.noAccess", { branch: branch.name })}</Callout>;

  const anyOpen = rounds.results.some((round) => isOpenState(round.state));
  // The round that waits for this person has its card on top: no second row, nor a reminder about the same round.
  const open = rounds.results.filter((round) => isOpenState(round.state) && round._id !== waiting?.round._id);
  const history = rounds.results.filter((round) => !isOpenState(round.state));
  const viewOnly = !access.canCount && !access.canStartCount;
  const start = access.canStartCount ? (
    // A branch has one open round at a time, so starting isn't the next step while there is one.
    <Button type="button" variant={anyOpen ? "ghost" : "default"} className="min-h-11" {...nearby(StartCountSheet)} onClick={() => setStarting(true)}>
      <Plus aria-hidden className="size-4" />
      {t("list.start")}
    </Button>
  ) : null;

  return (
    <div className="grid gap-5" data-testid="stock-counts">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex min-w-0 items-center gap-1.5">
          <h2 className="font-serif text-xl font-semibold text-foreground">{t("list.title")}</h2>
          <InfoTip label={t("list.about")}>{t("list.description")}</InfoTip>
        </div>
        {start}
      </div>

      {viewOnly ? <Callout role="status">{t("list.viewOnly")}</Callout> : null}
      {waiting ? <CountWaitingCard t={t} branchName={branch.name} waiting={waiting} onCancel={setCancelling} /> : null}
      {access.canStartCount ? <CountStaleCard t={t} branchName={branch.name} rounds={open} onCancel={setCancelling} /> : null}
      {access.lastFullCountAt !== null ? (
        <p className="text-sm text-muted-foreground" data-testid="last-full-count">
          {t("list.lastFull", { branch: branch.name, date: staffDate(access.lastFullCountAt) })}
        </p>
      ) : null}

      {rounds.status === "LoadingFirstPage" ? (
        <Card className={cn("overflow-hidden", PHONE_LIST)}><SkeletonRows label={t("list.loading")} rows={3} /></Card>
      ) : rounds.results.length === 0 ? (
        <Card className={cn("overflow-hidden", PHONE_LIST)}>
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
              <Card className={cn("overflow-hidden", PHONE_LIST)}><RoundList t={t} rounds={open} /></Card>
            </section>
          ) : null}
          {history.length ? (
            <section aria-labelledby="counts-history" className="grid gap-2">
              <h3 id="counts-history" className="text-sm font-semibold">{t("list.history")}</h3>
              <Card className={cn("overflow-hidden", PHONE_LIST)}><RoundList t={t} rounds={history} /></Card>
            </section>
          ) : null}
          {rounds.status === "CanLoadMore" ? (
            <Button type="button" variant="ghost" className="min-h-11 justify-self-start" onClick={() => rounds.loadMore(STOCK_PAGE_SIZE)}>
              {t("list.loadMore")}
            </Button>
          ) : null}
        </>
      )}

      {cancelling ? <CancelCountSheet t={t} branchId={branch.id} sessionId={cancelling} onClose={() => setCancelling(null)} /> : null}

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
            {round.salesMode === "pause" && isOpenState(round.state) ? (
              <StatusBadge tone="warning" label={t("salesPaused")} />
            ) : null}
            <StatusBadge tone={COUNT_STATE_TONE[round.state]} label={t(`states.${round.state}`)} />
            <ChevronRight aria-hidden className="size-4 shrink-0 text-muted-foreground" />
          </Link>
        </li>
      ))}
    </ul>
  );
}

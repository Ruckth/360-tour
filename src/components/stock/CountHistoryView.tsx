import { usePaginatedQuery, useQuery } from "convex/react";
import { api } from "convex/_generated/api";
import type { Id } from "convex/_generated/dataModel";
import { ExternalLink } from "lucide-react";
import { SkeletonRows } from "@/components/admin/admin-bulk";
import { Callout } from "@/components/admin/marketing/MarketingBits";
import { StatusBadge } from "@/components/admin/StatusBadge";
import { Button, ButtonLink } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import Link from "@/platform/link";
import { useQueryStatus } from "@/shared/convex/use-query-status";
import { staffDate, staffDateTime, staffTime } from "@/shared/format/dates";
import { cn } from "@/lib/utils";
import { PHONE_LIST } from "./phone-list";
import type { CountHeader } from "./count-display";
import type { CountCopy } from "./count-errors";
import { isSkippedLine, NOTE_CODES, SKIP_CODES, type CountReview } from "./count-review";
import { lineName, OwnCounts, reasonText, RoundHeading, roundSubtitle, signed } from "./CountRoundParts";
import { STOCK_PAGE_SIZE } from "./stock-format";

type Round = { t: CountCopy; branchId: Id<"branches">; branchName: string; header: CountHeader };
/** A recordChanges row as the history list returns it. A blind round's rows reach a non-lead without payloads. */
type HistoryRow = { _id: string; kind: string; actor: string; recordedAt: number; reason?: string; after?: Record<string, unknown> };
const EVENTS_PAGE = 20;

/**
 * A counter after sending: their own counts and when, while a lead reviews or the round posts. No system numbers
 * and no differences: the round may be blind, and only leads read the review.
 */
export function CountWaitingView({ t, branchId, branchName, header }: Round) {
  const posting = header.state === "posting";
  return (
    <div className="grid gap-4" data-testid="count-waiting">
      <RoundHeading t={t} title={t("sheet.title", { branch: branchName })} subtitle={roundSubtitle(t, header)} state={header.state} />
      <Callout role="status">
        {posting ? t("sheet.posting") : header.submittedAt ? t("waiting.review", { time: staffTime(header.submittedAt) }) : t("waiting.reviewPlain")}
      </Callout>
      <OwnCounts t={t} branchId={branchId} sessionId={header._id} />
    </div>
  );
}

/**
 * A posted or cancelled round, for anyone with a stock role: what happened and who did it, and for a posted round
 * the movements it wrote (each opens in Activity). A lead also gets the posted summary and the skipped lines. While
 * the round is blind a non-lead sees no numbers: no movements, no event details, only their own counts.
 */
export function CountHistoryView({ t, branchId, branchName, header }: Round) {
  const lead = header.permissions.canLead;
  const posted = header.state === "posted";
  // The posted summary needs the review; a cancelled round shows none.
  const review = useQueryStatus(api.commerce.stockCount.countReview, lead && posted ? { branchId, sessionId: header._id } : "skip");
  const events = usePaginatedQuery(api.settings.recordHistory.list, { entityType: "stockCount", entityId: header._id }, { initialNumItems: EVENTS_PAGE });
  const rows = events.results as HistoryRow[];
  const cancelled = rows.find((row) => row.kind === "count_cancelled");
  const reviewData = review.status === "success" ? review.data : null;

  return (
    <div className="grid gap-5" data-testid="count-history">
      <RoundHeading
        t={t}
        title={t("history.title", { branch: branchName, date: staffDate(header.startedAt) })}
        subtitle={[roundSubtitle(t, header), header.salesMode === "pause" ? t("history.salesPaused") : t("history.keepSelling")].join(" · ")}
        state={header.state}
        tags={header.selfApproved ? [t("review.selfApproved")] : []}
      />

      {posted ? (
        reviewData ? <PostedSummary t={t} branchId={branchId} branchName={branchName} review={reviewData} />
          : lead && review.status === "pending" ? <SkeletonRows label={t("history.loading")} rows={2} />
          : <Callout tone="success" role="status">{t("sheet.posted")}</Callout>
      ) : (
        <Callout role="status">
          <span className="block">
            {cancelled ? t("history.cancelledBy", { name: cancelled.actor, time: staffDateTime(cancelled.recordedAt), reason: header.cancelReason ?? cancelled.reason ?? "" })
              : t("sheet.cancelled", { reason: header.cancelReason ?? "" })}
          </span>
          <span className="mt-1 block text-muted-foreground">{t("history.keptForReference", { count: header.totals.counted, total: header.totals.lines })}</span>
        </Callout>
      )}

      <section aria-labelledby="count-events" className="grid gap-2">
        <h3 id="count-events" className="text-sm font-semibold">{t("history.happened")}</h3>
        <Card className={cn("overflow-hidden", PHONE_LIST)}>
          {events.status === "LoadingFirstPage" ? <SkeletonRows label={t("history.loading")} rows={3} /> : rows.length === 0 && events.status === "Exhausted" ? (
            <p className="px-4 py-6 text-center text-sm text-muted-foreground">{t("history.none")}</p>
          ) : (
            <ol className="divide-y divide-border">
              {rows.map((row) => (
                <li key={row._id} className="flex flex-wrap items-baseline gap-x-3 gap-y-0.5 px-4 py-2.5 text-sm">
                  <time className="w-28 shrink-0 text-xs tabular-nums text-muted-foreground" dateTime={new Date(row.recordedAt).toISOString()}>{staffDateTime(row.recordedAt)}</time>
                  <span className="min-w-0 flex-1 [overflow-wrap:anywhere]">{eventText(t, row)}</span>
                </li>
              ))}
            </ol>
          )}
        </Card>
        {events.status === "CanLoadMore" || events.status === "LoadingMore" ? (
          <Button type="button" variant="ghost" className="min-h-11 justify-self-start" disabled={events.status === "LoadingMore"} onClick={() => events.loadMore(EVENTS_PAGE)}>
            {t("history.loadMore")}
          </Button>
        ) : null}
      </section>

      {posted && (lead || !header.blind) ? <PostedChanges t={t} branchId={branchId} sessionId={header._id} /> : null}
      {posted && reviewData ? <PostingNotes t={t} branchId={branchId} sessionId={header._id} /> : null}
      {!lead ? <OwnCounts t={t} branchId={branchId} sessionId={header._id} /> : null}
    </div>
  );
}

/** One line of the timeline, from the round's recordChanges rows. Payload details only when the row carries them. */
function eventText(t: CountCopy, row: HistoryRow) {
  const name = row.actor;
  const after = row.after ?? {};
  const num = (key: string) => (typeof after[key] === "number" ? after[key] as number : undefined);
  switch (row.kind) {
    case "count_started": return t("history.started", { name });
    case "count_sent": {
      const counted = num("counted");
      const lines = num("lines");
      return counted !== undefined && lines !== undefined ? t("history.sentCounted", { name, count: counted, total: lines }) : t("history.sent", { name });
    }
    case "count_sent_back": {
      const lines = num("lines");
      return lines !== undefined ? t("history.sentBackCount", { name, count: lines }) : t("history.sentBack", { name });
    }
    case "count_recount_sent": return t("history.recountSent", { name });
    case "count_approved": {
      const changed = num("changed");
      return [
        t("history.approved", { name }),
        ...(after.selfApproved === true ? [t("history.selfApprovedPart")] : []),
        ...(after.partial === true ? [t("history.partialPart")] : []),
        ...(changed !== undefined ? [t("history.changedPart", { count: changed })] : []),
      ].join(" · ");
    }
    case "count_line_skipped":
      return typeof after.label === "string" ? t("history.lineSkipped", { name, label: after.label }) : t("history.lineSkippedPlain", { name });
    case "count_cancelled": return t("history.cancelled", { name, reason: row.reason ?? "" });
    default: return t("history.other", { name });
  }
}

/**
 * What posting did. "Block mode is now available" only when this round's posting unlocked Block; a later full count
 * says only that the branch is fully counted, and skipped lines or a partial count say why it didn't count.
 */
function PostedSummary({ t, branchId, branchName, review }: { t: CountCopy; branchId: Id<"branches">; branchName: string; review: CountReview }) {
  const access = useQuery(api.commerce.stock.access, { branchId });
  const { posting, totals } = review;
  const branchScope = review.scope.kind === "branch";
  return (
    <div className="grid gap-2 rounded-lg bg-emerald-50 p-4 dark:bg-emerald-950/30" data-testid="count-posted" role="status">
      <h3 className="text-base font-semibold">{t("posted.title")}</h3>
      <p className="text-sm">{t("posted.summary", { count: posting.posted, n: totals.match })}</p>
      {posting.approvedByLabel && posting.approvedAt ? (
        <p className="flex flex-wrap items-center gap-2 text-sm text-muted-foreground">
          {t("posting.approvedBy", { name: posting.approvedByLabel, time: staffDateTime(posting.approvedAt) })}
          {posting.selfApproved ? <StatusBadge tone="muted" label={t("review.selfApproved")} /> : null}
        </p>
      ) : null}
      {posting.skipped > 0 ? <p className="text-sm font-medium text-amber-800 dark:text-amber-300">{t("posted.skipped", { count: posting.skipped })}</p> : null}
      {posting.fullCount ? (
        <p className="text-sm font-medium">
          {t(posting.unlockedBlock ? "posted.fullCount" : "posted.fullCountOnly", { branch: branchName, date: staffDate(posting.postedAt ?? posting.approvedAt ?? review.startedAt) })}
        </p>
      ) : branchScope && review.partial ? (
        <p className="text-sm text-muted-foreground">{t("posted.partial")}</p>
      ) : branchScope && posting.skipped > 0 ? (
        <p className="text-sm text-muted-foreground">
          {access?.blockUnlocked ? t("posted.notFullSkippedUnlocked", { count: posting.skipped }) : t("posted.notFullSkipped", { count: posting.skipped })}
        </p>
      ) : null}
      <ButtonLink href="/admin/stock/activity" variant="ghost" className="min-h-11 justify-self-start">{t("posted.openActivity")}</ButtonLink>
    </div>
  );
}

/**
 * The count movements the round posted, each opening in Activity. Read from the round, so the owner (no stock grant)
 * sees them too. A zero move says what it did to Needs recount.
 */
function PostedChanges({ t, branchId, sessionId }: { t: CountCopy; branchId: Id<"branches">; sessionId: Id<"stockCountSessions"> }) {
  const changes = usePaginatedQuery(api.commerce.stockCount.countPostedChanges, { branchId, sessionId }, { initialNumItems: STOCK_PAGE_SIZE });
  return (
    <section aria-labelledby="count-changes" className="grid gap-2">
      <h3 id="count-changes" className="text-sm font-semibold">{t("history.changes")}</h3>
      <Card className={cn("overflow-hidden", PHONE_LIST)} data-testid="count-changes">
        {changes.status === "LoadingFirstPage" ? <SkeletonRows label={t("history.loading")} rows={3} /> : changes.results.length === 0 && changes.status === "Exhausted" ? (
          <p className="px-4 py-6 text-center text-sm text-muted-foreground">{t("history.changesNone")}</p>
        ) : (
          <ul className="divide-y divide-border">
            {changes.results.map((row) => (
              <li key={row._id}>
                <Link
                  href={`/admin/stock/activity?movementId=${row._id}`}
                  className="flex min-h-11 flex-wrap items-center gap-x-3 gap-y-0.5 px-4 py-2.5 text-sm transition hover:bg-muted/50 focus-visible:bg-muted focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
                  aria-label={t("history.openActivity", { name: row.itemLabel })}
                >
                  <span className="min-w-0 flex-1 font-medium [overflow-wrap:anywhere]">{row.itemLabel}</span>
                  <span className="w-14 shrink-0 text-right font-medium tabular-nums">{signed(row.delta)}</span>
                  <span className="w-full text-xs text-muted-foreground sm:w-48">
                    {row.recount === "cleared" ? t("history.recountCleared") : row.recount === "marked" ? t("history.recountMarked")
                      : row.reasonCode ? reasonText(t, row.reasonCode) : t("review.noReason")}
                  </span>
                  <ExternalLink aria-hidden className="size-4 shrink-0 text-muted-foreground" />
                </Link>
              </li>
            ))}
          </ul>
        )}
      </Card>
      {changes.status === "CanLoadMore" || changes.status === "LoadingMore" ? (
        <Button type="button" variant="ghost" className="min-h-11 justify-self-start" disabled={changes.status === "LoadingMore"} onClick={() => changes.loadMore(STOCK_PAGE_SIZE)}>
          {t("history.loadMore")}
        </Button>
      ) : null}
    </section>
  );
}

/**
 * Lines posting skipped (no movement, item left for a recount) or posted differently (a clamp, a bin note), changed or
 * not: the server lists only those lines, so the section shows only when there are some.
 */
function PostingNotes({ t, branchId, sessionId }: { t: CountCopy; branchId: Id<"branches">; sessionId: Id<"stockCountSessions"> }) {
  const lines = usePaginatedQuery(api.commerce.stockCount.countPostingNotes, { branchId, sessionId }, { initialNumItems: STOCK_PAGE_SIZE });
  const noted = lines.results.filter((line) => line.postSkip !== undefined);
  if (!noted.length) return null;
  return (
    <section aria-labelledby="count-skipped" className="grid gap-2">
      <h3 id="count-skipped" className="text-sm font-semibold">{t("posted.skippedTitle")}</h3>
      <Card className={cn("overflow-hidden", PHONE_LIST)}>
        <ul className="divide-y divide-border">
          {noted.map((line) => {
            const code = line.postSkip!;
            const skipped = isSkippedLine(line);
            const known = skipped ? SKIP_CODES.has(code) : NOTE_CODES.has(code);
            return (
              <li key={line._id} className="grid gap-0.5 px-4 py-2.5 text-sm">
                <span className="flex flex-wrap items-center gap-2">
                  <span className="min-w-0 font-medium [overflow-wrap:anywhere]">{lineName(t, line)}</span>
                  <StatusBadge tone={skipped ? "danger" : "warning"} label={skipped ? t("posted.skippedTag") : t("posted.notedTag")} />
                </span>
                <span className="text-xs text-muted-foreground">
                  {known ? t(`posted.codes.${code}`) : skipped ? t("posted.codes.other") : t("posted.codes.note")}
                </span>
              </li>
            );
          })}
        </ul>
      </Card>
      {lines.status === "CanLoadMore" || lines.status === "LoadingMore" ? (
        <Button type="button" variant="ghost" className="min-h-11 justify-self-start" disabled={lines.status === "LoadingMore"} onClick={() => lines.loadMore(STOCK_PAGE_SIZE)}>
          {t("review.loadMore")}
        </Button>
      ) : null}
    </section>
  );
}

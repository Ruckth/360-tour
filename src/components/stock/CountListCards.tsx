import { api } from "convex/_generated/api";
import type { Id } from "convex/_generated/dataModel";
import { ClipboardCheck, Clock, RotateCcw } from "lucide-react";
import type { ReactNode } from "react";
import { Button, ButtonLink } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { useNow } from "@/lib/staff-bookings";
import { useQueryStatus } from "@/shared/convex/use-query-status";
import { staffDate, staffDateTime } from "@/shared/format/dates";
import { countScopeText, isOpenState, type CountRoundRow } from "./count-display";
import type { CountCopy } from "./count-errors";

/**
 * What the open round waits for from this person: an approval they may give, or lines sent back to them. A branch has
 * at most one open round, so it is about one round.
 */
export function useWaitingCount({ branchId, rounds, lead }: { branchId: Id<"branches"> | undefined; rounds: CountRoundRow[]; lead: boolean }) {
  const open = branchId ? rounds.find((round) => isOpenState(round.state)) : undefined;
  const round = branchId && open ? { branchId, sessionId: open._id } : null;
  const review = useQueryStatus(api.commerce.stockCount.countReview, round && lead && open?.state === "review" ? round : "skip");
  // The round's header counts the recount lines this person may count, however many lines the recount holds.
  const recount = useQueryStatus(api.commerce.stockCount.countSession, round && !lead && open?.state === "recount" ? round : "skip");
  if (!open) return null;
  if (review.status === "success" && review.data.permissions.canApprove) return { kind: "approve" as const, round: open };
  const mine = recount.status === "success" ? recount.data.recountForYou?.lines ?? 0 : 0;
  return mine > 0 ? { kind: "recount" as const, round: open, mine } : null;
}

type Cancel = (sessionId: Id<"stockCountSessions">) => void;

/**
 * The card on top of the Counts list for a count that waits for this person, in place of a notification inbox. One
 * left for approval for a week also says so and can be cancelled from here, as the stale card does for other rounds.
 */
export function CountWaitingCard({ t, branchName, waiting, onCancel }: {
  t: CountCopy; branchName: string; waiting: NonNullable<ReturnType<typeof useWaitingCount>>; onCancel: Cancel;
}) {
  const now = useNow();
  const { round } = waiting;
  const days = waiting.kind === "approve" ? staleCountDays(round, now) : null;
  const href = `/admin/stock/counts/${round._id}` as const;
  const scope = countScopeText(t, round);
  return waiting.kind === "approve" ? (
    <ListCard
      testId="count-card-approve" icon={<ClipboardCheck aria-hidden className="size-5" />}
      title={t("cards.approveTitle", { count: 1 })}
      body={(
        <>
          {t("cards.approve", { kind: scope, time: round.submittedAt ? staffDateTime(round.submittedAt) : "" })}
          {days === null ? null : <span className="block">{t("cards.staleTitle", { branch: branchName, count: days })}</span>}
        </>
      )}
      action={(
        <span className="flex flex-wrap gap-2">
          <ButtonLink href={href} className="min-h-11">{t("cards.review")}</ButtonLink>
          {days === null ? null : <Button type="button" variant="outline" className="min-h-11" onClick={() => onCancel(round._id)}>{t("cancel.open")}</Button>}
        </span>
      )}
    />
  ) : (
    <ListCard
      testId="count-card-recount" icon={<RotateCcw aria-hidden className="size-5" />}
      title={t("cards.recountTitle")}
      body={t("cards.recount", { kind: scope, count: waiting.mine })}
      action={<ButtonLink href={href} className="min-h-11">{t("cards.recountOpen")}</ButtonLink>}
    />
  );
}

function ListCard({ testId, icon, title, body, action }: { testId: string; icon: ReactNode; title: string; body: ReactNode; action: ReactNode }) {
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

const DAY = 86_400_000;
/** An open round with no new counts for this long gets the card. */
const STALE_COUNT_DAYS = 7;

/** How many whole days an open round has gone without activity, if it is stale; a posting round never is. */
function staleCountDays(round: Pick<CountRoundRow, "state" | "lastActivityAt">, now: number) {
  if (round.state === "posting" || round.state === "posted" || round.state === "cancelled") return null;
  const days = Math.floor((now - round.lastActivityAt) / DAY);
  return days >= STALE_COUNT_DAYS ? days : null;
}

/**
 * "The Beach shop count has had no new counts for 7 days." For the people who can act on it (leads and the
 * owner): finish it, or cancel it. Worked out on read, in place of a reminder; nothing ever cancels a round
 * on its own.
 */
export function CountStaleCard({ t, branchName, rounds, onCancel }: {
  t: CountCopy; branchName: string; rounds: CountRoundRow[]; onCancel: Cancel;
}) {
  const now = useNow();
  const round = rounds.find((row) => staleCountDays(row, now) !== null);
  const days = round ? staleCountDays(round, now)! : 0;
  return round ? (
    <ListCard
      testId="count-card-stale" icon={<Clock aria-hidden className="size-5" />}
      title={t("cards.staleTitle", { branch: branchName, count: days })}
      body={t("cards.stale", { kind: countScopeText(t, round), date: staffDate(round.lastActivityAt), branch: branchName })}
      action={(
        <span className="flex flex-wrap gap-2">
          <ButtonLink href={`/admin/stock/counts/${round._id}`} className="min-h-11">{t("cards.staleOpen")}</ButtonLink>
          <Button type="button" variant="outline" className="min-h-11" onClick={() => onCancel(round._id)}>{t("cancel.open")}</Button>
        </span>
      )}
    />
  ) : null;
}

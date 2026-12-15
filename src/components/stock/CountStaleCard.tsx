import type { Id } from "convex/_generated/dataModel";
import { Clock } from "lucide-react";
import { useState } from "react";
import { Button, ButtonLink } from "@/components/ui/button";
import { useNow } from "@/lib/staff-bookings";
import { staffDate } from "@/shared/format/dates";
import { countScopeText, type CountRoundRow } from "./count-display";
import type { CountCopy } from "./count-errors";
import { ListCard } from "./CountListCards";
import { CancelCountSheet } from "./CountSheetParts";

const DAY = 86_400_000;
/** An open round with no new counts for this long gets the card. */
export const STALE_COUNT_DAYS = 7;

/** How many whole days an open round has gone without activity, if it is stale; a posting round never is. */
export function staleCountDays(round: Pick<CountRoundRow, "state" | "lastActivityAt">, now: number) {
  if (round.state === "posting" || round.state === "posted" || round.state === "cancelled") return null;
  const days = Math.floor((now - round.lastActivityAt) / DAY);
  return days >= STALE_COUNT_DAYS ? days : null;
}

/**
 * "The Beach shop count has had no new counts for 7 days." For the people who can act on it (leads and the
 * owner): finish it, or cancel it. Worked out on read, in place of a reminder; nothing ever cancels a round
 * on its own.
 */
export function CountStaleCard({ t, branchId, branchName, rounds }: {
  t: CountCopy; branchId: Id<"branches">; branchName: string; rounds: CountRoundRow[];
}) {
  const now = useNow();
  const [cancelling, setCancelling] = useState<Id<"stockCountSessions"> | null>(null);
  const round = rounds.find((row) => staleCountDays(row, now) !== null);
  const days = round ? staleCountDays(round, now)! : 0;
  return (
    <>
      {round ? (
        <ListCard
          testId="count-card-stale" icon={<Clock aria-hidden className="size-5" />}
          title={t("cards.staleTitle", { branch: branchName, count: days })}
          body={t("cards.stale", { kind: countScopeText(t, round), date: staffDate(round.lastActivityAt), branch: branchName })}
          action={(
            <span className="flex flex-wrap gap-2">
              <ButtonLink href={`/admin/stock/counts/${round._id}`} className="min-h-11">{t("cards.staleOpen")}</ButtonLink>
              <Button type="button" variant="outline" className="min-h-11" onClick={() => setCancelling(round._id)}>{t("cancel.open")}</Button>
            </span>
          )}
        />
      ) : null}
      {cancelling ? <CancelCountSheet t={t} branchId={branchId} sessionId={cancelling} onClose={() => setCancelling(null)} /> : null}
    </>
  );
}

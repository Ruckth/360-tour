import type { CustomerLens } from "convex/shared/customerLens";
import { Clock, CircleAlert } from "lucide-react";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";
import { dueText } from "./customer-chase";
import { unpaidHeadline } from "./customer-history";
import { TOUCH } from "./customer-ui";
import type { ProfileData } from "./use-profile-data";

/** "฿8,500 unpaid · Across 1 open bill"; a count or "To check" leads without "unpaid". */
const alertText = (headline: { value: string; hint: string }) =>
  headline.value === "To check" ? headline.hint : /^\d+ open bills?$/.test(headline.value) ? `${headline.value} · ${headline.hint}` : `${headline.value} unpaid · ${headline.hint}`;

const LINE = "flex flex-wrap items-center gap-x-3 gap-y-1 rounded-lg border px-3 py-2 text-sm";
const ACTION = cn("h-auto min-h-0 p-0 font-semibold", TOUCH);

/**
 * One line each for what needs staff now: unpaid bills (Collect opens the open-bill chooser) and a
 * follow-up due today or overdue (Open goes to the Activity tab, where To chase has its actions).
 * Both need the lens's `due`; a viewer without it sees neither, and nothing when there is nothing due.
 */
export function ProfileAlerts({ lens, data, onCollect, onOpenFollowUp, className }: {
  lens: CustomerLens; data: ProfileData; onCollect: () => void; onOpenFollowUp: () => void; className?: string;
}) {
  if (!lens.due) return null;
  const { unpaid, chase } = data;
  const bills = unpaid?.bills.length ?? 0;
  const headline = unpaid && bills ? unpaidHeadline(unpaid) : null;
  // Follow-ups only: balances show in Unpaid and expiries in Balances, so each is told once.
  const followUp = chase?.items.find((item) => item.kind === "manual" && (item.dueState === "today" || item.dueState === "overdue"));
  if (!headline && !followUp) return null;
  return (
    <div role="group" aria-label="Needs attention" className={cn("grid gap-2", className)}>
      {headline ? (
        <div className={cn(LINE, "border-destructive/30 bg-destructive/5")}>
          <CircleAlert aria-hidden className="size-4 shrink-0 text-destructive" />
          <p className="min-w-0 flex-1 font-medium [overflow-wrap:anywhere]">{alertText(headline)}</p>
          <Button variant="link" className={ACTION} onClick={onCollect}>Collect</Button>
        </div>
      ) : null}
      {followUp ? (
        <div className={cn(LINE, "border-amber-300 bg-amber-50 text-amber-950 dark:border-amber-400/40 dark:bg-amber-400/10 dark:text-amber-100")}>
          <Clock aria-hidden className="size-4 shrink-0" />
          <p className="min-w-0 flex-1 font-medium [overflow-wrap:anywhere]">
            Follow-up {followUp.dueState === "overdue" ? "overdue" : "due today"}: {followUp.reason}
            {followUp.dueState === "overdue" ? <span className="font-normal"> · {dueText(followUp)}</span> : null}
          </p>
          <Button variant="link" className={ACTION} onClick={onOpenFollowUp}>Open</Button>
        </div>
      ) : null}
    </div>
  );
}
